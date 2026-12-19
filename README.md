# Misskey Upload Debug

Misskeyのドライブにファイルをアップロードし、レスポンスやエラーの詳細をブラウザで確認するための診断ツールです。

## 起動

Node.js 24 以降、pnpm 11 を推奨します。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

表示されたローカルの HTTPS URL（既定は https://localhost:19802）を開きます。
開発サーバーは元プロジェクトと同様、basic-ssl を使用します。開発用証明書は自己署名です。

```sh
pnpm check
pnpm test
pnpm build
pnpm preview
```

ビルド成果物の `dist/` は静的ホスティングで配信できます。別途バックエンドは必要ありません。

## 使い方

1. MisskeyのサーバーURLを入力します。サーバーURLはlocalStorageに保存されます（クエリパラメータ `serverUrl` による初期値の指定も可能です。例: `?serverUrl=https%3A%2F%2Fmisskey.example`）。クエリ指定は保存済みURLより優先し、保存後にクエリから削除します（`keep=1` が指定されている場合を除く）。
2. アクセストークンを入力します。必要な権限は「ドライブを操作する」（`write:drive`）です。
   - または「MiAuthで認証」をクリックすると認証画面が別タブで開きます。許可した後、元のタブで「認証完了後にクリック」を押します。
3. 画像ファイルを選択します。プレビュー非対応の画像や破損ファイルも調査対象にできるよう、画像以外のファイルも選択可能です。
4. 必要に応じてAPIパラメーターを設定し、「アップロード」をクリックします。
5. 診断結果を確認し、「JSONコピー」または「JSON保存」でログを取り出します。

実際のドライブにファイルが作成されます。中断してもサーバー側で作成済みの場合があります。ファイルの自動削除や自動再試行は行いません。

## 調査できる内容

- POST先、リクエスト開始日時、送信したフォーム項目（トークンと画像のバイナリ本体を除く）
- ファイル名、MIMEタイプ、バイト数、最終更新日時、画面上のプレビューと画像寸法
- HTTPステータス、ステータステキスト、通信にかかった時間、ブラウザに公開されたレスポンスヘッダー
- Misskeyのエラーオブジェクト（`code`、`message`、`id`、`info` など、サーバーが実際に返した情報）。`INTERNAL_ERROR` では `error.info`（`error.info.e` の例外メッセージ・コード・発生ID、フォークによる追加フィールド等を含む）を個別表示し、診断JSONの `internalError.info` にも記録します。
- レスポンス本文の原文（HTMLやプレーンテキストも含む、トークンのマスクのみ）と、任意で展開できる整形済みJSON
- 通信失敗や本文取得失敗、キャンセル時のブラウザ例外

アップロードは `POST /api/drive/files/create` の multipart/form-data（`i`、`file`、オプション項目）で行います。
画像の変換・圧縮はせず、元の File をそのまま FormData に格納します。
Content-Type の boundary をブラウザに設定させ、SDK の自動JSON処理を通さずHTTP応答を取得します。

## 注意点

- `INTERNAL_ERROR` のレスポンスに `error.info` がなければ「返却なし」と表示します。[Misskey本家の画像アップロード処理](https://github.com/misskey-dev/misskey/blob/develop/packages/backend/src/server/api/endpoints/drive/files/create.ts) では、個別に処理していない例外はサーバー側に記録した後、詳細のない内部エラーを返す場合があります。クライアントから非公開のサーバーログは取得できません。管理者側のログとリクエスト時刻、利用可能であれば `error.info.e.id` を照合してください（外側の `error.id` は内部エラー共通の固定IDである場合があります）。
- CORS によって拒否されたレスポンスやDNS・TLS・接続障害時には、HTTPステータスや本文がブラウザに公開されない場合があります。DevToolsの Network / Console も確認してください。実際のサーバーへのリダイレクトは許可せず、資格情報の意図しない転送を防ぎます。
- トークンはCookieに1週間（Max-Age=604800秒）保存します。対応するサーバーのオリジンと一致する場合だけ復元し、トークンの入力欄を空にするかサーバーURLを変更するとCookieを削除します。トークンはlocalStorageやクエリパラメータに保存しません。復元だけでは有効期間を延長しません。
- CookieはSecureおよびSameSite=Strictを指定し、アプリのパスに限定します。静的アプリのJavaScriptから読み取る必要があるためHttpOnlyにはできません。共有端末では入力欄を空にするかブラウザのサイトデータを削除してください。ブラウザが保存を拒否した場合は自動復元されません。
- 送信は入力されたサーバーへ直接行います。ログ中では入力トークンをマスクしますが、画像URLなど別の個人情報が含まれている可能性があるため、外部共有前に確認してください。
- HTTPSのみ許可します（localhost、127.0.0.1、::1の開発サーバーはHTTPも可）。
- オプション項目の対応はサーバーバージョン・フォークに依存します。

## 使用ライブラリ

[FineArchs/misskey-emoji-register](https://github.com/FineArchs/misskey-emoji-register) と同じ依存パッケージ・バージョン範囲・pnpmロックファイルを使用します。Svelte 5 / TypeScript / Vite / Tailwind CSS / daisyUI / misskey-js / uuid などを使っています。元プロジェクトにある ffmpeg.wasm は依存関係の統一のために残していますが、診断時の画像処理には使用しません。

追加のテストライブラリは使用せず、Node.jsの標準テストランナーで、multipart、成功時、Misskeyエラー、非JSON、通信失敗、中断などを確認します。
