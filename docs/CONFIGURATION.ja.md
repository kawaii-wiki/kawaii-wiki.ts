<!-- i18n: language-switcher -->
[English](CONFIGURATION.md) | [日本語](CONFIGURATION.ja.md)

# 設定リファレンス

サーバーは起動時に環境変数を読み込みます。**bootstrap** とマークされた値は初回セットアップ時にデータベースを初期化し、その後は管理画面で変更可能です。シークレットやインフラ関連の値は環境変数のみで管理されます。`KAWAII_WIKI_*` が推奨されるプレフィックスで、レガシーの `TS_WIKI_*` エイリアスも1.x系では引き続き使用可能です。

## コアとデータベース

| 変数 | デフォルト | 用途 |
| --- | --- | --- |
| `PORT` | `4000` | HTTPリッスンポート |
| `NODE_ENV` | 未設定 | デプロイ時は `production` を使用 |
| `JWT_SECRET` | 本番環境以外はプロセスごとにランダム | 本番環境で必須。少なくとも32バイトのランダム値を使用。公式Dockerイメージは省略時に `/data/.jwt-secret` に生成・保存します。 |
| `KAWAII_WIKI_JWT_SECRET_FILE` | Dockerでは `/data/.jwt-secret` | `JWT_SECRET` が省略された場合にDockerエントリポイントが使用するファイル |
| `DATA_DIR` | `./data` | ランタイムファイルとローカルアセット |
| `WEB_DIST_DIR` | `apps/web/dist` | ビルド済みSPAのディレクトリ |
| `DATABASE_DRIVER` | `sqlite` | `sqlite`、`libsql`、`postgres`、または `mysql` |
| `DATABASE_PATH` | `DATA_DIR/ts-wiki.sqlite` | SQLiteファイルのパス |
| `LIBSQL_URL` | 未設定 | ローカルまたはリモートのlibSQL URL |
| `LIBSQL_AUTH_TOKEN` | 未設定 | リモートlibSQLの認証トークン |
| `LIBSQL_REPLICA_PATH` | `DATA_DIR` 配下 | 埋め込みレプリカファイル |
| `DATABASE_URL` | 未設定 | `postgres` または `mysql` の接続文字列。例: `postgres://user:pass@host:5432/db` または `mysql://user:pass@host:3306/db` |
| `DATABASE_SSL` | `false` | Postgres/MySQL の TLS: `false`、`true`（証明書を検証）、`require`（チェーンを検証せず TLS を強制。マネージド事業者向け） |
| `DATABASE_POOL_MAX` | ドライバ既定 | Postgres または MySQL のプール接続数の上限 |
| `KAWAII_WIKI_FTS_TOKENIZER` | `unicode61` | `unicode61` または `trigram`。既存のインデックスを変更する前にバックアップ推奨 |

TLSなしのMySQLでは、サーバーの再起動後などに `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` でログインに失敗することがあります。暗号化していない接続ではサーバーのRSA公開鍵を取得しなくなったためです。`DATABASE_SSL` を `true` または `require` にしてください。TLSを使えない場合は、`DATABASE_URL` に `?serverPublicKey=<URLエンコードしたPEM>` を付けてサーバーの鍵を固定します。代わりに `?allowPublicKeyRetrieval=true` を付けると以前の動作に戻りますが、通信経路上の第三者がデータベースのパスワードを復元できるようになります。

## 検索

| 変数 | デフォルト | 用途 |
| --- | --- | --- |
| `SEARCH_BACKEND` | `fts5` | `fts5`（選択したデータベースの組み込みインデックス）または `elasticsearch` |
| `ELASTICSEARCH_URL` | 未設定 | Elasticsearch のベースURL。`SEARCH_BACKEND=elasticsearch` の場合は必須 |
| `ELASTICSEARCH_API_KEY` | 未設定 | `ApiKey` 認証方式で送信するAPIキー |
| `ELASTICSEARCH_USERNAME`, `ELASTICSEARCH_PASSWORD` | 未設定 | APIキーを設定しない場合のBasic認証 |
| `ELASTICSEARCH_INDEX_PREFIX` | `kawaii-wiki` | バージョン付きインデックスとlive aliasのプレフィックス |

Elasticsearch は派生インデックスであり、正本ではありません。有効化後は管理画面から既存ページを再構築してください。クラスター停止中もページ書き込みはデータベース上のリトライoutboxに保存されます。検索ACLは件数、ページング、ハイライトより前にElasticsearchクエリ内で適用されます。

### 添付ファイルの本文

| 変数 | デフォルト | 用途 |
| --- | --- | --- |
| `KAWAII_WIKI_ATTACHMENT_TEXT` | `true` | PDFとDOCXの本文を読み取り、検索対象にする。`false` ではファイル名だけを検索 |
| `KAWAII_WIKI_ATTACHMENT_TEXT_TIMEOUT_MS` | `30000` | 1ファイルの読み取りにかける最長時間（ミリ秒） |
| `KAWAII_WIKI_ATTACHMENT_TEXT_MEMORY_MB` | `512` | 1ファイルの読み取りに使うメモリの上限（MB）。Linuxでのみ有効 |

サーバーは別のプロセスを使い、バックグラウンドで1ファイルずつ読み取ります。アップグレード後は、以前にアップロードされたファイルも読み取ります。一般的なPDFの読み取りには約250MBのメモリを使います。サーバー本体とは別にその分を空けておくか、上限を下げてください。上限を超えるファイルは「上限超過」と表示されます。

次の上限は固定です。ファイルは50MiBまで、本文は1ファイルにつき先頭の500,000文字まで、DOCXは構成要素10,000個、展開後64MiB、展開率250倍までです。管理 → 添付ファイルの本文で、各ファイルの状態と読み取れなかった理由を確認し、もう一度読み取れます。

スキャンしたページなど、画像内の文字は読み取りません。OCRは含まれておらず、スキャンしたファイルは「文字なし」と表示されます。検索できるようにするには、OCRソフトで文字情報を付けたファイルをアップロードしてください。

本文は、Elasticsearchを使う場合もwikiのデータベースに保存します。

### インポートジョブ

| 変数 | デフォルト | 用途 |
| --- | --- | --- |
| `KAWAII_WIKI_MIGRATION_MAX_SOURCE_MB` | `2048` | [インポートジョブ](MIGRATION.ja.md)にアップロードできるアーカイブの大きさ |
| `KAWAII_WIKI_MIGRATION_MAX_EXPANDED_MB` | `10240` | アーカイブの全ファイルを展開した大きさの合計 |
| `KAWAII_WIKI_MIGRATION_MAX_ITEMS` | `100000` | 1つのジョブで扱うページ、ファイルなどの数 |
| `KAWAII_WIKI_MIGRATION_RETENTION_DAYS` | `30` | 使われなくなったジョブのアップロードと読み込んだ内容を削除するまでの日数。削除後は取り消せない |
| `KAWAII_WIKI_MIGRATION_REQUESTS_PER_SECOND` | `5` | HTTPで読み取るインポート元への1秒あたりのリクエスト数 |
| `KAWAII_WIKI_MIGRATION_ALLOW_PRIVATE` | `false` | プライベートネットワークのアドレスからの読み取りを許可する |
| `KAWAII_WIKI_MIGRATION_SECRET` | `JWT_SECRET` | インポート元の認証情報を暗号化する。どちらもなければ、認証情報の必要なインポート元は使えない |

アーカイブは8MiBずつアップロードします。Wikiの前にあるプロキシで、この大きさのリクエストを許可してください。アップロードしたファイルと読み込んだファイルは `DATA_DIR/migrations`、R2ではバケットの `migrations/` 以下に置きます。展開後のアーカイブの約2倍の空きを用意してください。

次の上限は固定です。ページの本文は5MiB、1ファイルの展開率は200倍、開いているジョブは20件までです。1つのファイルの上限は、通常のアップロードと同じです。シークレットを変えると、認証情報をまだ使うジョブは止まるため、作り直しが必要です。

## AI

AIの執筆支援、回答、意味検索は、`KAWAII_WIKI_AI_PROVIDER` を設定しない限りオフです。`KAWAII_WIKI_AI_*` の各変数と、
何がどこに送られるかは [AI機能](AI.ja.md) を参照してください。

## 認証とポリシー

| 変数 | デフォルト | 用途 |
| --- | --- | --- |
| `KAWAII_WIKI_PUBLIC_ORIGIN` | ローカルサーバーのURL | リダイレクトやパスキー用のHTTPS公開オリジン |
| `PASSKEY_RP_ID` | public-originのホスト名 | WebAuthnのリライイングパーティID |
| `KAWAII_WIKI_SITE_NAME` | `kawaii-wiki.ts` | 認証発行者・表示名 |
| `KAWAII_WIKI_PRIVATE` | `false` | **Bootstrap:** ウィキの閲覧にログインを必須にする |
| `KAWAII_WIKI_REGISTRATION` | `open` | **Bootstrap:** `open` または `off` |
| `KAWAII_WIKI_REQUIRE_EMAIL_VERIFICATION` | `false` | **Bootstrap:** ログイン前にローカルメールの検証を要求 |
| `KAWAII_WIKI_REQUIRE_2FA` | `false` | **Bootstrap:** TOTPまたはパスキーを必須にする |
| `KAWAII_WIKI_JWT_TTL_SECONDS` | `2592000` | **Bootstrap:** セッションの有効期限（秒） |
| `KAWAII_WIKI_SEED_ADMIN_PASSWORD` | 生成される | `db:seed` でのみ使用される任意のパスワード |

OIDCは `OIDC_ENABLED`、`OIDC_PROVIDER_ID`、`OIDC_PROVIDER_LABEL`、`OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET`、`OIDC_REDIRECT_URI`、`OIDC_SCOPES`、`OIDC_ALLOW_REGISTRATION`、`OIDC_EMAIL_DOMAINS`、`OIDC_DEFAULT_ROLE` をサポートします。これらは `OIDC_1_*`、`OIDC_2_*` のように繰り返すか、JSON配列 `KAWAII_WIKI_OIDC_PROVIDERS` を使用してください。

SAML、LDAP、SCIMは `SAML_*`、`LDAP_*`、`SCIM_*` の環境変数で設定します。[SAML、LDAP、SCIM](ENTERPRISE_AUTH.ja.md)を参照してください。

スペースのページを読める人と編集できる人、個人スペースを作れるかどうかは、環境変数ではなく画面で設定します。[スペース](SPACES.ja.md)を参照してください。

## メール

| 変数 | デフォルト | 用途 |
| --- | --- | --- |
| `SMTP_URL` | 未設定 | SMTP接続URL。検証メールやリカバリメール送信に必須 |
| `SMTP_FROM` | サイト由来のアドレス | RFC 5322のFromヘッダー値 |
| `KAWAII_WIKI_SMTP_TIMEOUT_MS` | `10000` | SMTP操作のタイムアウト（ミリ秒） |

## メトリクスとトレース

どちらも、設定するまで無効です。

| 変数 | 既定値 | 内容 |
| --- | --- | --- |
| `KAWAII_WIKI_METRICS_TOKEN` | 未設定 | `Authorization: Bearer <token>` を付けたリクエストに `GET /api/metrics` で答える。16 文字以上 |
| `KAWAII_WIKI_TRACING_ENDPOINT` | 未設定 | トレースを OTLP/JSON (HTTP) で送る先。例: `http://localhost:4318/v1/traces` |
| `KAWAII_WIKI_TRACING_AUTHORIZATION` | 未設定 | 送り先が求める場合の `Authorization` ヘッダー |

### 何が遅く、何が失敗しているか

`/api/metrics` は Prometheus のテキスト形式です。トークンがなければ、このアドレス自体がありません。トークンがあるときは、そのトークンだけで開き、ログインした管理者でも開けません。`openssl rand -hex 32` で作り、収集側に渡してください。

```yaml
scrape_configs:
  - job_name: kawaii-wiki
    metrics_path: /api/metrics
    authorization:
      credentials_file: /etc/prometheus/kawaii-wiki.token
    static_configs:
      - targets: ['wiki.internal:4000']
```

| メトリクス | 分かること |
| --- | --- |
| `kawaii_wiki_http_requests_total` | `method`、`route`、`status` ごとの応答数 |
| `kawaii_wiki_http_request_duration_seconds` | 応答にかかった時間。`method` と `route` ごとのヒストグラム |
| `kawaii_wiki_problems_total` | ログに出た警告とエラー。`level`、`type`、`action` ごと |
| `process_resident_memory_bytes`、`process_start_time_seconds`、`kawaii_wiki_build_info` | プロセスとバージョン |

`route` は一致したパターン (`/api/bases/:id` など) で、実際に要求されたアドレスではありません。どのラベルにも、ページのタイトル、パス、名前、ID、秘密は入りません。件数はサーバーを再起動すると 0 に戻ります。

`kawaii_wiki_problems_total` には、1 秒を超えた Base の問い合わせ (`bases` / `slow_query`)、届かなかった Webhook (`webhooks` / `delivery_failed`)、送れなかったメール (`mail` / `send_failed`)、失敗したオートメーション (`bases` / `automation_failed`)、本文を読めなかった添付ファイル (`attachment.text` / `failed`)、検索インデックスの遅れ (`search` / `index_failed`)、Git 同期の失敗 (`git`)、想定外のエラー (`error` / `http.unhandled`) などが入ります。どれが起きたかは、同時に出るログの行で分かります。たとえば失敗は次の式で通知できます。

```promql
increase(kawaii_wiki_problems_total{level="error"}[10m]) > 0
```

遅いルートは次の式で調べます。

```promql
histogram_quantile(0.95, sum by (route, le) (rate(kawaii_wiki_http_request_duration_seconds_bucket[5m])))
```

件数はサーバープロセスごとなので、すべてのインスタンスから収集してください。

### リクエストの時間がどこにかかったか

送り先を設定すると、リクエストごとに 1 つのスパンができ、その下に、データベースと検索インデックスの呼び出しごとのスパンが付きます。名前はコード上のもの (`bases.listProperties` など) です。スパンに入るのはルートのパターン、メソッド、ステータスだけで、要求や応答の中身は入りません。プロキシが付けた `traceparent` ヘッダーは引き継ぎます。呼び出しが 200 回を超えるリクエストは、最初の 200 回を残し、省いた回数を記録します。送り先が止まっている間は、際限なく溜めずに捨てます。

OpenTelemetry SDK とその依存パッケージを増やさず、kawaii-wiki 自身がスパンを書きます。そのため `OTEL_*` の変数は読みません。

## アセット、ネットワーク、Webhook

| 変数 | デフォルト | 用途 |
| --- | --- | --- |
| `ASSET_MAX_BYTES` | `26214400` | **Bootstrap:** アップロード制限サイズ（バイト） |
| `ASSET_STORAGE` | `local` | `local` または `r2` |
| `ASSET_PUBLIC_BASE_URL` | 未設定 | 外部アセットのURLプレフィックス（任意） |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | 未設定 | R2の認証情報とバケット名 |
| `R2_ENDPOINT` | Cloudflareのエンドポイント | S3互換のエンドポイント（任意） |
| `KAWAII_WIKI_CORS_ORIGINS` | 本番環境では同一オリジン | カンマ区切りの許可ブラウザオリジン |
| `KAWAII_WIKI_TRUST_PROXY_HEADERS` | `false` | 信頼できるプロキシの背後でのみ転送ヘッダーを信頼 |
| `KAWAII_WIKI_WEBHOOK_ALLOW_PRIVATE` | `false` | プライベート/リンクローカルのWebhookターゲットを許可。信頼できるネットワーク外では危険 |
| `KAWAII_WIKI_WEBHOOK_MAX_ATTEMPTS` | `3` | 配信試行回数 |
| `KAWAII_WIKI_WEBHOOK_BACKOFF_MS` | `60000,120000,240000,480000,900000` | リトライ間隔（ミリ秒） |
| `KAWAII_WIKI_WEBHOOK_MAX_RESPONSE_BYTES` | `2000` | 保存されるレスポンスの先頭バイト数 |
| `KAWAII_WIKI_WEBHOOK_MAX_ERROR_BYTES` | `1000` | 保存されるエラーの先頭バイト数 |

## 外観、監査、リアルタイム、Git

外観のbootstrap変数は `KAWAII_WIKI_SITE_TITLE`、`KAWAII_WIKI_ACCENT_COLOR`、`KAWAII_WIKI_THEME`、`KAWAII_WIKI_ALLOW_HEAD_INJECTION`、`KAWAII_WIKI_DEFAULT_LOCALE`、`KAWAII_WIKI_TIMEZONE`、`KAWAII_WIKI_DATE_FORMAT` です。

Draw.ioのエディターと、ページにフレーム表示できるサイトは、**管理 → 外観**の設定です(どちらも既定は空)。詳しくは[表・カラム・ラベル・カード・図](BLOCKS.ja.md)を参照してください。サーバーはWebアプリのページに`Content-Security-Policy`ヘッダーを付け、フレームを動画プレイヤー、Draw.ioのエディター、登録したホストに限ります。独自のhead用HTMLを使っている間は、そのスクリプトが別のフレームを必要とするかもしれないため、付けません。リバースプロキシで独自のポリシーを設定する場合も、同じフレームを許可してください。

監査の保持期間は `KAWAII_WIKI_AUDIT_DB`、`KAWAII_WIKI_AUDIT_RETENTION_DAYS`、`KAWAII_WIKI_AUDIT_MAX_ROWS` を使用します。共同編集を含むマルチインスタンスのリアルタイムは `KAWAII_WIKI_EVENT_BUS`、`KAWAII_WIKI_INSTANCE_ID`、`KAWAII_WIKI_EVENT_POLL_MS` を使用します。詳しくは[マルチインスタンスモード](DESIGN.ja.md#マルチインスタンスモード)を参照してください。

Gitミラーリングは `KAWAII_WIKI_GIT_ENABLED`、`KAWAII_WIKI_GIT_DIR`、`KAWAII_WIKI_GIT_BRANCH`、`KAWAII_WIKI_GIT_REMOTE`、`KAWAII_WIKI_GIT_REMOTE_URL`、`KAWAII_WIKI_GIT_SOURCE_OF_TRUTH`、`KAWAII_WIKI_GIT_AUTHOR_NAME`、`KAWAII_WIKI_GIT_AUTHOR_EMAIL`、`KAWAII_WIKI_GIT_SYNC_INTERVAL_MS` を使用します。デフォルトではGitはコンテンツのミラーです。リモートリポジトリを正本とする場合は `KAWAII_WIKI_GIT_SOURCE_OF_TRUTH=true` を設定してください。この場合、起動時にGitを待機し、追跡されたMarkdownをインポートし、リポジトリに存在しないアクティブなデータベースページを削除します。ただしGitはデータベースのバックアップではありません。

ファイルには、個人スペースを除くすべてのページが入ります。下書きとメンバーのみのスペースのページも含まれるため、公開リポジトリに置くとそれらも公開されます。まだ公開していないページは、front matterの `status: draft` と `publishAt: <ISO 8601の日時>` で区別します。Gitを正本とする場合、`status` のない新規または変更されたファイルは公開ページとして扱います。それ以外の場合、`status` のないファイルを取り込んでもページの状態は変わりません。

wikiとリモートが同じ箇所を変更していた場合、同期はマージを取り消し、取り込みもpushもせず、対象のファイル名を管理者用Gitパネルに表示します。解決するには、`KAWAII_WIKI_GIT_DIR` で `git pull --no-rebase` を実行し、ファイルを直してコミットしてから、もう一度同期してください。

公開コンテンツリポジトリの例:

```env
KAWAII_WIKI_GIT_ENABLED=true
KAWAII_WIKI_GIT_SOURCE_OF_TRUTH=false
KAWAII_WIKI_GIT_REMOTE_URL=https://github.com/OWNER/wiki-content.git
KAWAII_WIKI_GIT_BRANCH=main
KAWAII_WIKI_GIT_AUTHOR_NAME=Wiki Editor
KAWAII_WIKI_GIT_AUTHOR_EMAIL=wiki@example.com
KAWAII_WIKI_GIT_SYNC_INTERVAL_MS=300000
```

`KAWAII_WIKI_GIT_REMOTE_URL` に個人アクセストークンを埋め込まないでください。プライベートまたは書き込み可能なリモートにはホストやコンテナレベルでSSHデプロイキーを設定してください。管理者用Gitパネルはステータスを表示し、これらの設定でサービスを再デプロイ後に明示的な同期を実行します。

データベースURL、libSQLトークン、Elasticsearch認証情報、R2キー、SMTP URL、OIDCクライアントシークレット、`JWT_SECRET` は環境変数専用のシークレットです。デプロイ基盤のシークレットマネージャーまたはマウントしたシークレットファイルから渡し、リポジトリへのコミット、管理画面への貼り付け、サポートログへの記載は避けてください。TLSを有効にし、選択したデータベース、インデックスプレフィックス、R2バケットだけに権限を限定してください。稼働中のバックエンドを変更する前に[アップグレードとロールバック](UPGRADING.ja.md)を確認してください。
