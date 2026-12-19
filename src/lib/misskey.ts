import { api } from "misskey-js";
import type { DriveFilesCreateRequest } from "misskey-js/entities.js";
import { v4 as uuid } from "uuid";

export type UploadOptions = Omit<DriveFilesCreateRequest, "file"> & {
  file: File;
};
export type Outcome =
  | "success"
  | "http-error"
  | "api-error"
  | "unexpected-response"
  | "network-error"
  | "aborted"
  | "body-error";

export interface Diagnostic {
  outcome: Outcome;
  request: {
    method: "POST";
    url: string;
    startedAt: string;
    form: Record<string, unknown>;
  };
  elapsedMs: number;
  response?: {
    status: number;
    statusText: string;
    url: string;
    type: ResponseType;
    headers: Record<string, string>;
    body: string | null;
    json?: unknown;
  };
  apiError?: unknown;
  internalError?: {
    // The info is supplied by Misskey; some versions/endpoints omit it.
    info?: unknown;
  };
  exception?: { name: string; message: string; stack?: string };
}

export function getServerUrlFromQuery(
  search: string,
  fallback = "",
): string {
  return new URLSearchParams(search).get("serverUrl") ?? fallback;
}

export const SERVER_URL_STORAGE_KEY = "misskey-upload-debug:serverUrl";
const TOKEN_COOKIE_NAME = "misskey-upload-debug-token";
const TOKEN_MAX_AGE = 7 * 24 * 60 * 60;

export function normalizeOrigin(value: string): string {
  const input = value.trim();
  if (!input) throw new Error("サーバーURLを入力してください。");
  const url = new URL(
    /^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : "https://" + input,
  );
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error(
      "サーバーのオリジンのみを入力してください（例: https://misskey.example）。",
    );
  }
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    throw new Error(
      "HTTPS を使用してください。HTTP はローカルの検証サーバーのみ許可します。",
    );
  }
  return url.origin;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// Store the origin together with the token, so a query parameter or an edited
// server URL cannot reuse credentials issued for another server.
export function readTokenCookie(cookie: string, serverUrl: string): string {
  try {
    const origin = normalizeOrigin(serverUrl);
    const prefix = TOKEN_COOKIE_NAME + "=";
    const entry = cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix));
    if (!entry) return "";
    const data = record(
      JSON.parse(decodeURIComponent(entry.slice(prefix.length))),
    );
    return data?.origin === origin && typeof data.token === "string"
      ? data.token
      : "";
  } catch {
    return "";
  }
}

export function makeTokenCookie(
  serverUrl: string,
  token: string,
  path: string,
): string {
  let value = "";
  let maxAge = 0;
  if (token.trim()) {
    try {
      value = encodeURIComponent(
        JSON.stringify({
          origin: normalizeOrigin(serverUrl),
          token: token.trim(),
        }),
      );
      maxAge = TOKEN_MAX_AGE;
    } catch {
      // Do not persist a credential with an invalid server URL.
    }
  }
  return `${TOKEN_COOKIE_NAME}=${value}; Max-Age=${maxAge}; Path=${path}; Secure; SameSite=Strict`;
}

export function createMiAuth(origin: string) {
  const session = uuid();
  const server = normalizeOrigin(origin);
  const url = new URL("/miauth/" + session, server);
  url.searchParams.set("name", "misskey-upload-debug");
  url.searchParams.set("permission", "write:drive");
  return { session, origin: server, url: url.href };
}

export async function checkMiAuth(
  auth: ReturnType<typeof createMiAuth>,
): Promise<string> {
  const client = new api.APIClient({ origin: auth.origin });
  // The pinned SDK uses native fetch at runtime but declares a narrower type.
  const rawFetch = client.fetch as unknown as typeof fetch;
  const response = await rawFetch(
    auth.origin + "/api/miauth/" + auth.session + "/check",
    {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
  if (!response.ok) throw new Error("MiAuth: HTTP " + response.status);
  const data = record(await response.json());
  if (data?.ok !== true || typeof data.token !== "string" || !data.token) {
    throw new Error("認証が完了していません。認証画面を確認してください。");
  }
  return data.token;
}

export async function upload(
  server: string,
  token: string,
  options: UploadOptions,
  signal?: AbortSignal,
): Promise<Diagnostic> {
  const origin = normalizeOrigin(server);
  const credential = token.trim();
  if (!credential) throw new Error("アクセストークンを入力してください。");
  const client = new api.APIClient({ origin, credential });
  const url = origin + "/api/drive/files/create";
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const redact = (value: string) => {
    const escaped = JSON.stringify(credential).slice(1, -1);
    const sanitized = value.split(credential).join("[REDACTED]");
    return escaped === credential
      ? sanitized
      : sanitized.split(escaped).join("[REDACTED]");
  };
  function redactJson(value: unknown): unknown {
    if (typeof value === "string") return redact(value);
    if (Array.isArray(value)) return value.map(redactJson);
    const obj = record(value);
    return obj
      ? Object.fromEntries(
          Object.entries(obj).map(([key, item]) => [
            redact(key),
            redactJson(item),
          ]),
        )
      : value;
  }
  const form = new FormData();
  form.append("i", credential);
  form.append("file", options.file);
  const sent: Record<string, unknown> = {
    i: "[REDACTED]",
    file: {
      name: redact(options.file.name),
      type: options.file.type || "(unknown)",
      size: options.file.size,
      lastModified: new Date(options.file.lastModified).toISOString(),
    },
  };
  for (const field of [
    "name",
    "folderId",
    "comment",
    "isSensitive",
    "force",
  ] as const) {
    const value = options[field];
    if (value == null) continue;
    form.append(field, String(value));
    sent[field] = typeof value === "string" ? redact(value) : value;
  }

  const result: Diagnostic = {
    outcome: "network-error",
    request: { method: "POST", url: redact(url), startedAt, form: sent },
    elapsedMs: 0,
  };
  try {
    // APIClient.request() parses JSON and discards HTTP metadata. Use its fetch
    // directly and let the browser generate the multipart boundary.
    const rawFetch = client.fetch as unknown as typeof fetch;
    const response = await rawFetch(url, {
      method: "POST",
      body: form,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal,
    });
    const headers = Object.fromEntries(
      Array.from(response.headers.entries(), ([key, value]) => [
        key,
        /^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(key)
          ? "[REDACTED]"
          : redact(value),
      ]),
    );
    result.response = {
      status: response.status,
      statusText: redact(response.statusText),
      url: redact(response.url),
      type: response.type,
      headers,
      body: null,
    };
    result.outcome = "body-error";
    const raw = await response.text();
    result.response.body = redact(raw);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
      result.response.json = redactJson(parsed);
    } catch {
      // Non-JSON HTTP errors (e.g. a reverse proxy's HTML page) remain visible.
    }
    const data = record(parsed);
    if (data && "error" in data) {
      result.apiError = redactJson(data.error);
      const error = record(data.error);
      if (error?.code === "INTERNAL_ERROR") {
        result.internalError = Object.hasOwn(error, "info")
          ? { info: redactJson(error.info) }
          : {};
      }
    }
    if (!response.ok) result.outcome = "http-error";
    else if (data && "error" in data) result.outcome = "api-error";
    else if (response.status === 200 && typeof data?.id === "string" && data.id)
      result.outcome = "success";
    else result.outcome = "unexpected-response";
  } catch (error) {
    if (signal?.aborted) result.outcome = "aborted";
    const err = error instanceof Error ? error : new Error(String(error));
    result.exception = {
      name: redact(err.name),
      message: redact(err.message),
      stack: err.stack ? redact(err.stack) : undefined,
    };
  } finally {
    result.elapsedMs = Math.round(performance.now() - start);
  }
  return result;
}
