import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeOrigin,
  getServerUrlFromQuery,
  readTokenCookie,
  makeTokenCookie,
  upload,
  createMiAuth,
  checkMiAuth,
} from "../src/lib/misskey.ts";

const token = "example-token";
const server = "https://misskey.example";
const file = new File([new Uint8Array([137, 80, 78, 71, 0, 255])], "test.png", {
  type: "image/png",
});

test("serverUrl query parameter prefills only the server URL", () => {
  assert.equal(getServerUrlFromQuery("?serverUrl=https://misskey.example"), server);
  assert.equal(
    getServerUrlFromQuery("?serverUrl=https%3A%2F%2Fmisskey.example"),
    server,
  );
  assert.equal(getServerUrlFromQuery(""), "");
  assert.equal(getServerUrlFromQuery("?serverUrl="), "");
  assert.equal(getServerUrlFromQuery("?accessToken=secret"), "");
  assert.equal(getServerUrlFromQuery("", server), server);
  assert.equal(
    getServerUrlFromQuery("?serverUrl=https://other.example", server),
    "https://other.example",
  );
  assert.equal(getServerUrlFromQuery("?serverUrl=", server), "");
});

test("token cookies expire after one week and are bound to a server origin", () => {
  const value = "token=abc;def%123";
  const cookie = makeTokenCookie(server, value, "/misskey-upload-debug/");
  assert.match(cookie, /Max-Age=604800/);
  assert.match(cookie, /Path=\/misskey-upload-debug\//);
  assert.match(cookie, /; Secure; SameSite=Strict$/);
  const entry = cookie.split(";")[0];
  assert.equal(readTokenCookie("unrelated=1; " + entry, server), value);
  assert.equal(readTokenCookie(entry, "misskey.example/"), value);
  assert.equal(readTokenCookie(entry, "https://other.example"), "");
  assert.equal(readTokenCookie(entry, "https://misskey.example:444"), "");
});

test("empty tokens, invalid servers and malformed cookies cannot restore credentials", () => {
  const deleted = makeTokenCookie(server, "", "/misskey-upload-debug/");
  assert.match(deleted, /Max-Age=0/);
  assert.equal(readTokenCookie(deleted.split(";")[0], server), "");
  const invalid = makeTokenCookie("http://other.example", token, "/");
  assert.match(invalid, /Max-Age=0/);
  assert.equal(readTokenCookie("misskey-upload-debug-token=%ZZ", server), "");
  assert.equal(readTokenCookie("", server), "");
});

test("origin validation prevents credentials and plaintext remote uploads", () => {
  assert.equal(normalizeOrigin("misskey.example/"), server);
  assert.equal(
    normalizeOrigin("http://localhost:3000"),
    "http://localhost:3000",
  );
  for (const input of [
    "http://misskey.example",
    "https://me:pw@misskey.example",
    "https://misskey.example/api",
    "https://misskey.example?x=1",
  ]) {
    assert.throws(() => normalizeOrigin(input));
  }
});

test("MiAuth requests only write:drive and obtains a confirmed token", async (t) => {
  const auth = createMiAuth(server);
  assert.equal(new URL(auth.url).searchParams.get("permission"), "write:drive");
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, server + "/api/miauth/" + auth.session + "/check");
    assert.equal(init.method, "POST");
    return Response.json({ ok: true, token });
  });
  assert.equal(await checkMiAuth(auth), token);
});

test("multipart preserves the original file bytes, records HTTP metadata and masks credentials", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, server + "/api/drive/files/create");
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.ok(!init.headers);
    const request = new Request(url, init);
    assert.match(
      request.headers.get("content-type"),
      /^multipart\/form-data; boundary=/,
    );
    const form = await request.formData();
    assert.equal(form.get("i"), token);
    assert.equal(form.get("force"), "true");
    assert.equal(form.get("isSensitive"), "false");
    assert.equal(form.get("name"), "custom.png");
    assert.equal(form.get("folderId"), null);
    assert.equal(form.get("file").type, file.type);
    assert.equal(form.get("file").name, file.name);
    assert.deepEqual(await form.get("file").bytes(), await file.bytes());
    return Response.json(
      { id: "abc", name: "test.png", echoed: token },
      {
        headers: { "x-request-id": "req-123" },
      },
    );
  });
  const result = await upload(server, token, {
    file,
    name: "custom.png",
    force: true,
    isSensitive: false,
  });
  assert.equal(result.outcome, "success");
  assert.equal(result.response.status, 200);
  assert.equal(result.response.headers["x-request-id"], "req-123");
  assert.equal(result.response.json.id, "abc");
  assert.ok(!JSON.stringify(result).includes(token));
  assert.equal(result.request.form.i, "[REDACTED]");
});

test("structured Misskey INTERNAL_ERROR is preserved", async (t) => {
  const error = {
    code: "INTERNAL_ERROR",
    message: "Internal error",
    id: "error-id",
    info: { detail: "debug info" },
  };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error }, { status: 500 }),
  );
  const result = await upload(server, token, { file });
  assert.equal(result.outcome, "http-error");
  assert.equal(result.response.status, 500);
  assert.deepEqual(result.apiError, error);
  assert.deepEqual(result.internalError, { info: error.info });
  assert.equal(result.response.body, JSON.stringify({ error }));
});

test("Misskey's nested internal exception fields are exposed without losing extra fields", async (t) => {
  const info = {
    e: {
      message: "Original exception message",
      code: "Error",
      id: "unique-error-id",
      stack: "Error: Original exception message\n    at example",
    },
    extra: { authorization: token },
  };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: { code: "INTERNAL_ERROR", info } }, { status: 500 }),
  );
  const result = await upload(server, token, { file });
  assert.deepEqual(result.internalError, {
    info: { e: info.e, extra: { authorization: "[REDACTED]" } },
  });
  assert.ok(!JSON.stringify(result).includes(token));
});

test("INTERNAL_ERROR without info does not invent exception details", async (t) => {
  const error = { code: "INTERNAL_ERROR", message: "Internal error", id: "generic-id" };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error }, { status: 500 }),
  );
  const result = await upload(server, token, { file });
  assert.deepEqual(result.internalError, {});
  assert.equal(result.response.body, JSON.stringify({ error }));
});

test("HTTP status text and JSON response formatting are preserved", async (t) => {
  const body = ' {\n  "error": { "code": "SAMPLE_ERROR", "message": "Original message" }\n}\n';
  t.mock.method(globalThis, "fetch", async () =>
    new Response(body, {
      status: 422,
      statusText: "Custom status text",
      headers: { "content-type": "application/json" },
    }),
  );
  const result = await upload(server, token, { file });
  assert.equal(result.response.status, 422);
  assert.equal(result.response.statusText, "Custom status text");
  assert.equal(result.response.body, body);
  assert.equal(result.apiError.message, "Original message");
  assert.equal(result.internalError, undefined);
});

test("non-JSON HTTP error retains raw reverse-proxy HTML", async (t) => {
  const body = "<html>413 Request Entity Too Large</html>";
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(body, {
        status: 413,
        headers: { "content-type": "text/html" },
      }),
  );
  const result = await upload(server, token, { file });
  assert.equal(result.outcome, "http-error");
  assert.equal(result.response.body, body);
  assert.equal(result.response.json, undefined);
});

test("2xx error envelope is not treated as success", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: { code: "UNEXPECTED" } }),
  );
  const result = await upload(server, token, { file });
  assert.equal(result.outcome, "api-error");
});

test("unexpected successful HTTP status/body is detected", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("<html>Login</html>"),
  );
  assert.equal(
    (await upload(server, token, { file })).outcome,
    "unexpected-response",
  );
});

test("network error with no HTTP response includes exception details", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  const result = await upload(server, token, { file });
  assert.equal(result.outcome, "network-error");
  assert.equal(result.response, undefined);
  assert.equal(result.exception.message, "Failed to fetch");
});

test("response body error preserves response status", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("Body interrupted"));
          },
        }),
        { status: 502 },
      ),
  );
  const result = await upload(server, token, { file });
  assert.equal(result.outcome, "body-error");
  assert.equal(result.response.status, 502);
  assert.equal(result.response.body, null);
});

test("abort is distinguished from generic network failure", async (t) => {
  const controller = new AbortController();
  controller.abort();
  t.mock.method(globalThis, "fetch", async (_, init) => {
    init.signal.throwIfAborted();
  });
  const result = await upload(server, token, { file }, controller.signal);
  assert.equal(result.outcome, "aborted");
});
