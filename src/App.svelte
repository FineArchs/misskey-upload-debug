<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    normalizeOrigin,
    getServerUrlFromQuery,
    SERVER_URL_STORAGE_KEY,
    readTokenCookie,
    makeTokenCookie,
    createMiAuth,
    checkMiAuth,
    upload,
    type Diagnostic,
    type Outcome,
  } from "./lib/misskey";

  function saveServerUrl(value: string): boolean {
    try {
      localStorage.setItem(
        SERVER_URL_STORAGE_KEY,
        value.trim() ? normalizeOrigin(value) : "",
      );
      return true;
    } catch {
      return false;
    }
  }

  function loadServerUrl(): string {
    let saved = "";
    try {
      saved = localStorage.getItem(SERVER_URL_STORAGE_KEY) ?? "";
    } catch {
      // Storage may be disabled by the browser.
    }
    const url = new URL(window.location.href);
    const initial = getServerUrlFromQuery(url.search, saved);
    // As in misskey-emoji-register, consume the query parameter after saving
    // it, unless keep is specified. Leave other parameters and the hash intact.
    if (
      url.searchParams.has("serverUrl") &&
      saveServerUrl(initial) &&
      !url.searchParams.get("keep")
    ) {
      url.searchParams.delete("serverUrl");
      try {
        window.history.replaceState(window.history.state, "", url);
      } catch {
        // The query value is still usable if history cannot be updated.
      }
    }
    return initial;
  }

  function loadToken(serverUrl: string): string {
    try {
      return readTokenCookie(document.cookie, serverUrl);
    } catch {
      return "";
    }
  }

  function saveToken(serverUrl: string, value: string): void {
    try {
      const path = new URL(".", window.location.href).pathname;
      document.cookie = makeTokenCookie(serverUrl, value, path);
    } catch {
      // Keep the in-memory token usable even when cookies are disabled.
    }
  }

  let server = loadServerUrl();
  let token = loadToken(server);
  let auth: ReturnType<typeof createMiAuth> | null = null;
  let authBusy = false;
  let authMessage = "";
  let file: File | null = null;
  let previewUrl = "";
  let imageWidth = 0;
  let imageHeight = 0;
  let previewFailed = false;
  let name = "";
  let folderId = "";
  let comment = "";
  let force = false;
  let isSensitive = false;
  let busy = false;
  let controller: AbortController | null = null;
  let diagnostic: Diagnostic | null = null;
  let message = "";
  let exportMessage = "";

  const outcomeLabels: Record<Outcome, string> = {
    success: "アップロード成功",
    "http-error": "HTTP エラー",
    "api-error": "Misskey API エラー",
    "unexpected-response": "想定外のレスポンス",
    "network-error": "通信エラー",
    "body-error": "レスポンス本文の取得エラー",
    aborted: "中断",
  };

  function resetAuth(event: Event) {
    server = (event.currentTarget as HTMLInputElement).value;
    saveServerUrl(server);
    token = "";
    saveToken(server, token);
    auth = null;
    authMessage = "";
  }

  function updateToken(event: Event) {
    token = (event.currentTarget as HTMLInputElement).value;
    saveToken(server, token);
  }

  function prepareAuth() {
    authMessage = "";
    try {
      auth = createMiAuth(server);
      server = auth.origin;
      saveServerUrl(server);
      window.open(auth.url, "_blank", "noopener,noreferrer");
    } catch (error) {
      authMessage = String(error);
    }
  }

  async function finishAuth() {
    const session = auth;
    if (!session || authBusy) return;
    authBusy = true;
    authMessage = "";
    try {
      const result = await checkMiAuth(session);
      if (auth !== session) return;
      token = result;
      saveToken(session.origin, token);
      auth = null;
      authMessage = "認証完了";
    } catch (error) {
      if (auth === session) authMessage = String(error);
    } finally {
      authBusy = false;
    }
  }

  function selectFile(event: Event) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    file = (event.currentTarget as HTMLInputElement).files?.[0] ?? null;
    previewUrl = file ? URL.createObjectURL(file) : "";
    imageWidth = 0;
    imageHeight = 0;
    previewFailed = false;
  }

  async function send() {
    if (busy || !file) return;
    message = "";
    exportMessage = "";
    diagnostic = null;
    busy = true;
    controller = new AbortController();
    try {
      const origin = normalizeOrigin(server);
      server = origin;
      saveServerUrl(server);
      diagnostic = await upload(
        origin,
        token,
        {
          file,
          name: name || undefined,
          folderId: folderId.trim() || undefined,
          comment: comment || undefined,
          force,
          isSensitive,
        },
        controller.signal,
      );
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    } finally {
      busy = false;
      controller = null;
    }
  }

  function diagnosticText() {
    return JSON.stringify(diagnostic, null, 2);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(diagnosticText());
      exportMessage = "診断ログをコピーしました。";
    } catch {
      exportMessage = "コピーに失敗しました。JSON保存を使用してください。";
    }
  }
  function download() {
    const url = URL.createObjectURL(
      new Blob([diagnosticText()], { type: "application/json" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "misskey-upload-debug.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  onDestroy(() => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    controller?.abort();
  });
</script>

<header class="border-b border-base-300 bg-base-100">
  <div class="mx-auto flex max-w-7xl items-center gap-3 px-5 py-5">
    <span class="font-mono text-sm font-bold text-primary">POST</span>
    <h1 class="text-xl font-bold tracking-tight">Misskey Upload Debug</h1>
  </div>
</header>

<main class="mx-auto max-w-7xl space-y-5 px-4 py-6 lg:px-6">
  <p class="text-sm text-base-content/75">
    画像をそのままドライブに送信し、APIの返答と通信エラーを確認します。
  </p>
  <div
    class="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
  >
    <section
      class="min-w-0 rounded-xl border border-base-300 bg-base-100 p-5 shadow-sm"
    >
      <h2 class="mb-5 text-lg font-bold">アップロード設定</h2>
      <form
        onsubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <fieldset class="space-y-4" disabled={busy || authBusy}>
          <div class="form-control">
            <label class="label-text mb-1 font-medium" for="server"
              >サーバーURL</label
            >
            <input
              id="server"
              class="input input-bordered w-full"
              bind:value={server}
              oninput={resetAuth}
              placeholder="https://misskey.example"
              required
              autocomplete="off"
              spellcheck="false"
            />
          </div>
          <div class="form-control">
            <label class="label-text mb-1 font-medium" for="token"
              >アクセストークン</label
            >
            <input
              id="token"
              class="input input-bordered w-full"
              type="password"
              bind:value={token}
              oninput={updateToken}
              required
              autocomplete="off"
              spellcheck="false"
              placeholder="アクセストークンを入力"
            />
            <div class="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                class="btn btn-outline btn-sm"
                onclick={prepareAuth}>MiAuthで認証</button
              >
              {#if auth}
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  onclick={finishAuth}>認証完了後にクリック</button
                >
              {/if}
            </div>
            {#if authMessage}<p class="mt-2 break-words text-sm" role="status">
                {authMessage}
              </p>{/if}
            <p class="mt-2 text-xs text-base-content/65">
              トークンはこのブラウザに1週間保存されます。入力欄を空にすると削除されます。
            </p>
          </div>
          <div class="divider my-1"></div>
          <div class="form-control">
            <label class="label-text mb-1 font-medium" for="file"
              >画像ファイル</label
            >
            <input
              id="file"
              type="file"
              class="file-input file-input-bordered w-full"
              onchange={selectFile}
              required
            />
          </div>
          {#if file}
            <div class="rounded-lg bg-base-200 p-3">
              {#if previewUrl && !previewFailed}
                <img
                  class="mx-auto mb-3 max-h-40 max-w-full rounded object-contain"
                  src={previewUrl}
                  alt="選択画像のプレビュー"
                  onload={(e) => {
                    imageWidth = (e.currentTarget as HTMLImageElement)
                      .naturalWidth;
                    imageHeight = (e.currentTarget as HTMLImageElement)
                      .naturalHeight;
                  }}
                  onerror={() => {
                    previewFailed = true;
                  }}
                />
              {:else if previewFailed}
                <p class="mb-3 text-sm text-warning">
                  ブラウザではプレビューできません（送信は可能です）。
                </p>
              {/if}
              <dl
                class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm"
              >
                <dt class="text-base-content/65">ファイル名</dt>
                <dd class="break-all">{file.name}</dd>
                <dt class="text-base-content/65">MIME</dt>
                <dd class="break-all font-mono">{file.type || "(unknown)"}</dd>
                <dt class="text-base-content/65">サイズ</dt>
                <dd class="font-mono">{file.size.toLocaleString()} bytes</dd>
                {#if imageWidth > 0}
                  <dt class="text-base-content/65">寸法</dt>
                  <dd>{imageWidth} × {imageHeight} px</dd>
                {/if}
              </dl>
            </div>
          {/if}
          <details class="rounded-lg border border-base-300 p-3">
            <summary class="cursor-pointer text-sm font-medium"
              >APIパラメーター（オプション）</summary
            >
            <div class="mt-3 space-y-3">
              <label class="form-control gap-1"
                ><span class="label-text">name</span>
                <input
                  class="input input-sm input-bordered"
                  bind:value={name}
                  placeholder="指定なし"
                />
              </label>
              <label class="form-control gap-1"
                ><span class="label-text">folderId</span>
                <input
                  class="input input-sm input-bordered"
                  bind:value={folderId}
                  placeholder="ルートフォルダー"
                />
              </label>
              <label class="form-control gap-1"
                ><span class="label-text">comment</span>
                <textarea
                  class="textarea textarea-bordered"
                  bind:value={comment}
                  placeholder="指定なし"
                ></textarea>
              </label>
              <label class="flex cursor-pointer items-center gap-3"
                ><input
                  type="checkbox"
                  class="checkbox checkbox-sm"
                  bind:checked={force}
                />
                <span class="text-sm">force（重複時も強制アップロード）</span
                ></label
              >
              <label class="flex cursor-pointer items-center gap-3"
                ><input
                  type="checkbox"
                  class="checkbox checkbox-sm"
                  bind:checked={isSensitive}
                /> <span class="text-sm">isSensitive</span></label
              >
            </div>
          </details>
          <button
            class="btn btn-primary w-full"
            type="submit"
            disabled={!server.trim() ||
              !token.trim() ||
              !file ||
              busy ||
              authBusy}
          >
            {#if busy}<span class="loading loading-spinner loading-sm"
              ></span>送信中…{:else}アップロード{/if}
          </button>
        </fieldset>
        {#if busy}
          <button
            class="btn btn-outline mt-3 w-full"
            type="button"
            onclick={() => controller?.abort()}>中断</button
          >
        {/if}
        {#if message}<p
            class="mt-3 break-words text-sm text-error"
            role="alert"
          >
            {message}
          </p>{/if}
      </form>
    </section>

    <section
      class="min-w-0 rounded-xl border border-base-300 bg-base-100 p-5 shadow-sm"
    >
      <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-lg font-bold">診断結果</h2>
        {#if diagnostic}
          <div class="flex flex-wrap gap-2">
            <button class="btn btn-outline btn-sm" onclick={copy}
              >JSONコピー</button
            >
            <button class="btn btn-outline btn-sm" onclick={download}
              >JSON保存</button
            >
          </div>
        {/if}
      </div>
      {#if busy}
        <div
          class="flex min-h-52 items-center justify-center gap-3 text-sm"
          role="status"
        >
          <span class="loading loading-spinner"></span>レスポンス待機中
        </div>
      {:else if diagnostic}
        <div class="mb-4 flex flex-wrap items-center gap-3" role="status">
          <span
            class="badge {diagnostic.outcome === 'success'
              ? 'badge-success'
              : diagnostic.outcome === 'aborted'
                ? 'badge-warning'
                : 'badge-error'}">{outcomeLabels[diagnostic.outcome]}</span
          >
          {#if diagnostic.response}<span class="font-mono font-semibold"
              >HTTP {diagnostic.response.status}
              {diagnostic.response.statusText}</span
            >{/if}
          <span class="text-sm text-base-content/65"
            >{diagnostic.elapsedMs.toLocaleString()} ms</span
          >
        </div>
        {#if exportMessage}<p class="mb-3 text-sm" role="status">
            {exportMessage}
          </p>{/if}
        {#if diagnostic.apiError !== undefined}
          <h3 class="mb-2 font-semibold">Misskey error</h3>
          <pre
            class="mb-4 max-h-80 overflow-auto rounded-lg bg-base-200 p-3 text-sm text-error">{JSON.stringify(
              diagnostic.apiError,
              null,
              2,
            )}</pre>
        {/if}
        {#if diagnostic.exception}
          <h3 class="mb-2 font-semibold">ブラウザ例外</h3>
          <pre
            class="mb-3 max-h-80 overflow-auto rounded-lg bg-base-200 p-3 text-sm">{JSON.stringify(
              diagnostic.exception,
              null,
              2,
            )}</pre>
          {#if diagnostic.outcome === "network-error"}
            <p class="mb-4 text-sm">
              CORS・DNS・TLS・通信切断・リダイレクトなどが考えられます。ブラウザの開発者ツールも確認してください。
            </p>
          {:else if diagnostic.outcome === "aborted"}
            <p class="mb-4 text-sm">
              通信は中断しましたが、サーバー側で登録が完了している場合があります。
            </p>
          {/if}
        {/if}
        <div class="space-y-3">
          <details class="rounded-lg border border-base-300 p-3" open>
            <summary class="cursor-pointer font-semibold">リクエスト</summary>
            <pre
              class="mt-3 max-h-80 overflow-auto rounded bg-base-200 p-3 text-sm">{JSON.stringify(
                diagnostic.request,
                null,
                2,
              )}</pre>
          </details>
          {#if diagnostic.response}
            <details class="rounded-lg border border-base-300 p-3">
              <summary class="cursor-pointer font-semibold"
                >レスポンスヘッダー</summary
              >
              <pre
                class="mt-3 max-h-80 overflow-auto rounded bg-base-200 p-3 text-sm">{JSON.stringify(
                  diagnostic.response.headers,
                  null,
                  2,
                )}</pre>
              <p class="mt-2 text-xs text-base-content/65">
                ブラウザから参照可能なヘッダーのみ。
              </p>
            </details>
            {#if diagnostic.response.json !== undefined}
              <details class="rounded-lg border border-base-300 p-3" open>
                <summary class="cursor-pointer font-semibold"
                  >レスポンス JSON</summary
                >
                <pre
                  class="mt-3 max-h-96 overflow-auto rounded bg-base-200 p-3 text-sm">{JSON.stringify(
                    diagnostic.response.json,
                    null,
                    2,
                  )}</pre>
              </details>
            {/if}
            <details
              class="rounded-lg border border-base-300 p-3"
              open={diagnostic.response.json === undefined}
            >
              <summary class="cursor-pointer font-semibold"
                >レスポンス本文（非整形）</summary
              >
              <pre
                class="mt-3 max-h-96 overflow-auto rounded bg-base-200 p-3 text-sm">{diagnostic
                  .response.body === null
                  ? "(取得できませんでした)"
                  : diagnostic.response.body || "(空)"}</pre>
            </details>
          {/if}
        </div>
        <p class="mt-4 text-xs text-base-content/65">
          アクセストークンを伏せていますが、ログを共有する前に個人情報や画像URL等が含まれていないか確認してください。
        </p>
      {:else}
        <div
          class="flex min-h-52 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-base-300 px-5 text-center"
        >
          <p class="font-medium">まだ診断結果がありません</p>
          <p class="text-sm text-base-content/65">
            画像を選択してアップロードすると、ここに結果が表示されます。
          </p>
        </div>
      {/if}
    </section>
  </div>
</main>
