<!-- i18n: language-switcher -->
[English](DESIGN.md) | [日本語](DESIGN.ja.md)

# kawaii-wiki.ts — 設計とアーキテクチャ

全体像と*なぜ*そうしたか。セットアップと1分間の概要については
[README](../README.md)を参照してください。実装状況とロードマップについては[HANDOFF.md](HANDOFF.md)を参照してください。

## Wiki.jsとの違い

kawaii-wiki.tsは[Wiki.js](https://js.wiki)に触発されており、それに対する意図的な反応です。Wiki.js v3
("vega")は2021年から開発中で2025年時点でベータ版がなく、v2は機能凍結状態にあります。kawaii-wiki.tsは良いアイデア（リッチなMarkdownレンダリング、重み付けされた全文検索、埋め込み可能な「ブロック」コンセプト）を保持しつつ、v3の完成を難しくしていたものを排除しています：グローバルな可変`WIKI`ゴッドオブジェクト、1000行のモデル、fire-and-forgetレンダリング、非トランザクション書き込み、大きなリッチエディタのフロントエンドバンドルなどです。

| | Wiki.js v3 (vega) | kawaii-wiki.ts |
|---|---|---|
| 共有状態 | グローバル可変の`WIKI`シングルトン、どこからでもアクセス可能 | 明示的な依存性注入；純粋なコア、エッジで副作用 |
| ドメインロジック | 1000行のObjectionモデルに混在 | `@kawaii-wiki/core`の純粋関数、`Result<T, E>`を返す |
| 保存 → レンダリング | レンダリングはfire-and-forgetジョブ；ページは一瞬空白になり、インデックスは遅延 | レンダリング＋リビジョン＋検索インデックスを**1トランザクション**で処理 |
| API | Apollo GraphQL（スキーマ＋リゾルバ＋コード生成） | Elysia型付きルート＝契約；**Eden Treaty**、コード生成なし |
| 検索 | すべてのバックエンド（PG、Algolia、Elasticなど） | 1つのバックエンドに特化：SQLite **FTS5**、BM25、重み付けカラム |
| フロントエンド | Quasar + TipTap + Monaco（約1MB JS） | Vue 3 + UnoCSS + CodeMirror；Viteビルド出力からバンドルサイズを検証済み |
| 認証 | 20以上のPassport戦略 | ローカル/OIDC/TOTP/passkey認証、プライベートモード、取り消し可能なJWTセッション |

## アーキテクチャ

Bunワークスペースのモノレポで、1つのルール：**依存関係は内向きに向かう**。純粋なコアはHTTPやデータベースについて何も知らず、ウェブアプリとサーバーは両方ともコアに依存し、互いには依存しません（サーバーの*型*だけはクライアントが無料でインポートします）。

```
kawaii-wiki.ts/
├── packages/
│   └── core/              @kawaii-wiki/core — 純粋でアイソモーフィック、I/Oなし
│       └── src/
│           ├── result.ts      Result<T, E> — 例外なしのエラー処理
│           ├── errors.ts      AppErrorのユニオン → HTTPステータスマッピング
│           ├── slug.ts        Unicode対応のパス/見出しスラッグ（日本語を保持）
│           ├── permissions.ts can(principal, action) — 1つの認可テーブル
│           ├── markdown.ts    markdown-itパイプライン → { html, toc }
│           ├── frontmatter.ts Markdownファイルのフロントマター解析/シリアライズヘルパー
│           └── page.ts        純粋な入力バリデーション
├── apps/
│   ├── server/            @kawaii-wiki/server — Bun + Elysia
│   │   └── src/
│   │       ├── db/            Drizzleスキーマ、FTS5マイグレーション、シード/リセット
│   │       ├── services/      pages · search · users · assets  (DIファクトリ)
│   │       ├── http/          Elysiaアプリ（`App`型をエクスポート）＋エラーマッピング
│   │       └── index.ts       env → db → app → listen
│   └── web/               @kawaii-wiki/web — Vue 3 + Vite + UnoCSS + Pinia
│       └── src/
│           ├── lib/api.ts     Eden Treatyクライアント（サーバーのAppから型取得）
│           ├── lib/           ブランディング · i18n · markdownEnhance · pageTemplates · realtime
│           ├── composables/   useSearch · useTheme · useMarkdownFeatures · usePresence · useForceGraph
│           ├── stores/        auth · pages (Pinia)
│           ├── components/    AppHeader/Footer · CommandPalette · PageHeader/Tree/Toc/Comments
│           │                  MarkdownEditor · VisualEditor · CollabEditor · ImageUploadDialog
│           │                  ModalDialog · DrawerSheet · InteractiveGraph · 管理パネル
│           └── views/         Admin · Page/View/Edit · Search · Graph · Events · Changes · Auth/Profile
└── reference/             学習用のローカルWiki.js v2/v3ソースチェックアウト（gitignore対象）
```

### 関数型プログラミングの選択

- **純粋なコア、エッジで副作用。** `@kawaii-wiki/core`はI/Oやグローバルを含みません。レンダリング、スラッグ、バリデーション、権限は純粋関数で、マイクロ秒単位でテスト可能です。
- **例外ではなく`Result<T, E>`。** サービスは型付き結果を返し、HTTP層だけがエラーをステータスコードに変換します（`unwrap` → `onError`）。
- **シングルトンではなく依存性注入。** `createDb()` → `createServices(db)` → `createApp({ db, env })`。テストはインメモリDBを起動して注入し、グローバルのモックは不要です。
- **スキーマが唯一の真実の源。** Drizzleの型はサービスを通り、Elysiaを経て、Eden Treaty経由でVueアプリに流れ、生成物はありません。

## 動作の仕組み

**ページの保存**（`createPage`/`updatePage`）は原子操作です。1トランザクション内でサーバーは：権限をチェックし（`can`）、入力を検証・正規化し、MarkdownをHTML＋目次にレンダリングし、ページ行を書き込み、前のバージョンを`page_revisions`にスナップショットし、FTS5インデックスを更新します。呼び出しが返る時点でページは完全にレンダリングされ、**かつ**検索可能です—競合はありません。

**検索**はSQLite FTS5テーブルを`SearchIndexer`インターフェースで使い、BM25ランキング、エスケープされた`snippet()`ハイライト、ページング、総件数、ページごとのACLフィルタリングを備えています。カラムの重み付けはタイトル ≫ 説明 ≫ 本文 ≫ コメント/アセットで、Wiki.jsのPostgreSQL `tsvector`の考え方を踏襲しつつ、依存なしの単一バックエンドです。ユーザー入力は寛容なプレフィックスクエリに変換され、引用符付きフレーズは正確、`-term`は除外、タイトルのみのスコープはサーバー側で構築され、正確/プレフィックスのタイトルマッチと軽い新しさブーストでランキングを形成します。コメントや参照されたアセットファイル名も所有ページの結果にインデックスされます。

**添付ファイルの本文**（`apps/server/src/attachments/`）は、ファイルごとに `asset_texts` に保存します。この表は処理待ちの列も兼ねます。サーバーは期限付きで行を確保するため、複数のインスタンスで作業を分担でき、途中で停止したインスタンスが処理を止めることもありません。ファイルの解析はサーバー本体では行いません。`sandbox.ts` が環境変数を持たないプロセスを起動し、標準入力でファイルを渡し、時間かメモリの上限を超えると強制終了します。結果はファイルのSHA-256と `EXTRACTOR_VERSION` とともに保存します。同じファイルから得られる本文が変わる変更をしたときは、この番号を上げると全ファイルを読み直します。DOCXは独自のZIP・XMLリーダーで読みます。固定の上限で停止し、文書型宣言を拒否するため、実体参照の展開は起こりません。PDFは `pdfjs-dist` で読みます。検索では、まず閲覧者が開けるファイルを決め、その中だけで語を探します。そのため、結果、抜粋、件数からほかのファイルの存在は分かりません。OCRは含みません。文字のないファイルは `no-text` となり、OCRを別の処理として加える場合の起点になります。

**インポートジョブ**（`apps/server/src/migration/`）は、読み取りと書き込みを分けています。アダプターは1種類のインポート元を読み、ページとファイルを渡します。基盤はそれを専用の場所に置き、変更内容を決め、`services/pages.ts` と `services/assets.ts` を通して書き込みます。そのため、履歴、リンク、検索、Webhookはほかの変更と同じように働きます。ジョブの表は処理待ちの列を兼ね、添付ファイルの本文と同じく期限付きで確保します。アイテムは何かをする前に内容を記録し、作るページのIDも最初から決まっているため、どこで中断しても、同じことを2度せずに続けられます。`content_origins` は、どのページがどこから来たか、インポートがどのバージョンを書いたかを覚えています。更新と取り消しはこれをページと比べ、人が変更したものには触れません。詳しくは [MIGRATION.ja.md](MIGRATION.ja.md) を参照してください。

> **CJK / 日本語検索の注意。** デフォルトのFTS5トークナイザーは`unicode61`で、英語や欧州言語の散文はよくランク付けしますが日本語は分割しません。CJKが多いコンテンツでは最初のマイグレーション前に
> `KAWAII_WIKI_FTS_TOKENIZER=trigram`を設定してください。既存DBはFTS仮想テーブルを再構築する必要があります：SQLiteをバックアップし、
> `KAWAII_WIKI_FTS_TOKENIZER=trigram bun run db:reindex-search`を実行してください。
> 軽量なタイプミス許容は将来的に外部エンジンの課題です：SQLite FTS5 trigramはCJK/部分文字列マッチに役立ちますが、汎用スペル補正は`SearchIndexer`の後回しです。

**テーマとブランディング**は実行時設定で、ビルド時定数ではありません。サーバーはサイトタイトル、アクセントカラー、テーマ、ロゴ、ファビコン、フッターのテキスト/リンク、ヘッダーリンク、カスタムCSSの安全な公開設定を提供します。ウェブアプリは外観設定をCSS変数（`--c-bg`、`--c-surface`、`--c-text`、`--c-border`、`--c-accent`、`--radius`）にマッピングし、主要なコントロール、レンダーブロック、コードブロックが再コンパイルなしに更新可能です。カスタムhead HTMLはカスタムCSSと意図的に分離されており、`KAWAII_WIKI_ALLOW_HEAD_INJECTION=true`のときのみサーバーから送信されます。

**Markdownレンダリング**は依然として純粋でアイソモーフィックですが、拡張の継ぎ目があります。`createRenderer({ features, plugins, fences })`はテストや埋め込み用に独立したmarkdown-itインスタンスを作成し、
`registerFenceRenderer(info, render)`はプロセス全体の型付きフェンスレンダラーをデフォルトパイプラインに追加します。組み込みはイベント、コールアウト、インフォボックス/プロフィール、リンク/ソーシャル、埋め込み、Mermaidソース、コンテンツタブフェンスをカバー。オプションのレンダラー機能は絵文字ショートコードとKaTeX数式を追加します。Mermaidは意図的にクライアント側のみでレンダリングされ、公開設定`enableMermaid`がオンのときのみ有効です。サーバーはエスケープ済みソースをフォールバックとして保存します。

**ページテンプレート**はウェブクライアントの決定論的な組み込みとSQLiteに永続化されたカスタムテンプレートに分かれています。エディタは`/api/templates`と`/_templates`でカスタムテンプレートを管理し、`_new`は両方を統合したピッカーを提供します。テンプレートのメタデータはタイトル、パス、ラベル、ステータス、ロケール、レビュー日を事前入力でき、追加のページモデルは不要です。

**ナビゲーション設定**は公開設定モデルにあります。`homePath`はルートページの解決とパンくずリストのホームリンクを制御します。`navItems`は表示される順序付きの組み込みヘッダー項目を保持し、`navLinks`はアイコン付きリンクと1階層のグループ化された子要素をデスクトップとモバイルのヘッダーメニューに対応させます。

**型**はコード生成なしで共有されます。サーバーは`App`型をエクスポートし、`apps/web/src/lib/api.ts`は`treaty<App>(...)`を使うため、すべてのリクエストのパス、クエリ、ボディはコンパイル時に実際のルートと照合されます。

**バンドルサイズはVite出力から測定され、推定ではありません。** v0.4.19時点で、ViteはVue、Markdownレンダリング、CodeMirror、Yjsコラボレーション、認証ヘルパー、KaTeX、Mermaid、highlight.jsのために手動ベンダーチャンクを使用しています。代表的な`bun run build`の報告は：エントリーポイント**36.56 KB gzip**、Vue **43.45 KB gzip**、Markdownパイプライン **68.72 KB gzip**、選択されたhighlight言語 **29.33 KB gzip**、Yjsコラボレーション **29.57 KB gzip**、CodeMirrorエディタ **855.62 KB gzip**、オプトインMermaid **943.61 KB gzip**。Markdownハイライトは`highlight.js`コアと選択された一般的な言語を使い、全言語エントリではありません。highlight.jsのCSSテーマはレンダリングされたコードブロックがある場合のみMarkdown強化で読み込まれます。将来のパフォーマンス作業は古い「`~43 KB gzip`」主張を繰り返すのではなく、チェック済みビルド出力と比較すべきです。

## マルチインスタンスモード

サーバーはデフォルトでDBベースのリアルタイムイベントバス（`KAWAII_WIKI_EVENT_BUS=db`）を使用します。ページ変更イベントは共有SQLiteデータベースに書き込まれ、すべてのサーバープロセスがそのログをポーリングするため、1つのインスタンスのSSE購読者は別のインスタンスがページを作成、編集、移動、削除したときに通知されます。

複数のAPIインスタンスを実行するには、同じ`DATABASE_PATH`を指し、`JWT_SECRET`を同一にし、各プロセスに異なる`PORT`を割り当てます：

```bash
DATABASE_PATH=./data/ts-wiki.sqlite JWT_SECRET=dev PORT=4000 KAWAII_WIKI_INSTANCE_ID=kawaii-wiki.ts-1 bun run dev:server
DATABASE_PATH=./data/ts-wiki.sqlite JWT_SECRET=dev PORT=4001 KAWAII_WIKI_INSTANCE_ID=kawaii-wiki.ts-2 bun run dev:server
```

共同編集も同じデータベースを使います。編集セッションは1ページにつき1つで、各インスタンスは自分に接続している人の変更をセッションのログに書き込み、ほかのインスタンスの変更を読み取ります。別々のインスタンスにつながっている人同士でも、同じ本文を編集でき、互いのカーソルが見えます。セッションは再起動後も残り、5分以内に戻れば続きから編集できます。SQLite、PostgreSQL、MySQLで動作します。libSQLでは、リモートへの書き込みが入力中のサーバーを止めてしまうため、セッションは1つのインスタンスの中だけで共有します。同じページを編集する人は同じインスタンスに振り分けてください。

変更がほかのインスタンスに届くまでの時間は`KAWAII_WIKI_EVENT_POLL_MS`（既定は250）で決まります。ページを見ている人の一覧（プレゼンス）は、これまでどおりインスタンスごとです。

単一プロセスのテストや非常に小規模なローカル実行では、`KAWAII_WIKI_EVENT_BUS=memory`にすると、イベントと編集セッションをプロセスの中だけで扱います。

## リアルタイム、プレゼンス、コラボレーション

- `/api/events`は認証済みのServer-Sent Eventsストリームです。ページ書き込み、Git同期インポート、コラボレーションの自動保存によって発行される`page:changed`イベントを運びます。
- `/api/presence`は「閲覧/編集」状態のための装飾的なWebSocketチャネルです。プレゼンスのIDは表示専用で、サーバー側でユーザーごとに重複排除されます。
- `/api/collab/:room`はYjs WebSocketプロトコルを話します。サーバーは各ルームを現在のページ内容とバージョンで初期化し、エディタートークンを要求し、`pages.saveContent`を通じて永続化します。古いバージョンのルームが新しいAPIやGit同期の書き込みを上書きできないようにバージョンチェックを行います。

## 管理、Git同期、監査ログ

最初に登録されたアカウントまたはシードされた管理者が初期管理者です。管理者専用ルートはページの変更と同じ純粋な権限チェックを使います。Git同期はページサービスのミラー/インポートアダプターで、DB書き込みはMarkdownファイルをコミットし、外部Gitコミットは通常のページ作成/更新/削除経路を通じてインポートされます。

すべてのHTTPリクエストと書き込み側アクションは構造化JSONログを発行します。リクエストログはメソッド、パス、ステータス、所要時間、IP、利用可能ならユーザーIDを記録します。監査ログは認証、ページ、管理、アセット、Git同期、コラボ自動保存アクションを記録し、デフォルトでこれらの監査イベントは`audit_log`に保持され、管理者向けの監査画面に使われます。`KAWAII_WIKI_AUDIT_DB=false`で標準出力のみのデプロイも可能です。

## ページのレビュー

状態遷移は `packages/core/src/review.ts` にあります。データベースに保存するのは、レビューの段階（`in-review`、`approved` など）と対象の版だけです。確認済みかどうかは、段階と日付、そして対象の版と今のページの比較から、読み込みのたびに求めます。書き込み側で印を消す必要がないため、経路が増えても消し忘れは起きません。

- 判断は1つのトランザクションで保存します。判断したあとにレビューかページが変わっていれば保存せず、新しい状態でやり直します。同時に2人が承認しても、それぞれ1回だけ数えます。
- `services/review-people.ts` は、今のアカウント、グループ、ページルールからレビューできる人を求めます。レビュー中に退職したり権限を失ったりした人の承認は、数えなくなります。完了した承認はそのまま残ります。
- 職務分離が有効なら、自分が書いたか提出した内容は承認できません。執筆者の多くは版の記録から分かります。`page_text_authors` には共同編集と、削除した版の執筆者を残します。`page_metadata_revisions` には、本文などを変えなかった保存を残します。はっきりしない場合は執筆者として扱います。
- 通知の時期は、各インスタンスが1分ごとに調べます。どのインスタンスが送るかは `page_review_reminders` の行で決め、通知と一緒に保存します。Webhookに知らせる前に止まった場合は、5分後に別のインスタンスが同じイベントIDで知らせます。
- サイトのAPIキー、Git同期、自動化による変更には、対応する人がいません。ほかの変更と同じように承認を無効にしますが、次のレビューから外れる人はいません。個人用APIキーによる変更は、キーの持ち主が書いたものとして扱います。
- レビューポリシーは、ページルールと同じくサイト管理の設定です。サイトのエクスポートには含まれず、データベースのバックアップには含まれます。

## バックアップ戦略

SQLiteが正準のストアです。オンラインでバックアップするには：

```bash
sqlite3 data/ts-wiki.sqlite ".backup 'backups/kawaii-wiki.ts-$(date +%F).sqlite'"
rsync -a data/assets/ backups/assets/
```

アップロードされたアセットディレクトリはデータベーススナップショットと一緒にバックアップしてください。GitミラーリングはSQLiteバックアップの代わりにはなりません。なぜならロール、リビジョンメタデータ、アセット、検索状態はMarkdownファイルだけでは完全に表現されないからです。

## スクリプト

| コマンド | 内容 |
|---|---|
| `bun run dev` | サーバー＋ウェブを一緒に起動（ホットリロード） |
| `bun run dev:server` / `dev:web` | 片方だけ起動 |
| `bun run db:migrate` | スキーマ適用（サーバー起動時にも自動実行） |
| `bun run db:seed` | 管理者＋サンプルページ（冪等） |
| `bun run db:reset` | SQLiteファイルを削除 |
| `bun run build` | ウェブアプリの本番ビルド |
| `bun run test` | コア＋サーバーテスト（`bun test`） |
| `bun run typecheck` | すべてのワークスペースの型チェック |

## 意図的にシンプル（現時点では）

v0ではあえて除外し、後で簡単に追加可能なもの：マルチサイト、SSR、より重いエディタ/プラグインマーケットプレイス。アーキテクチャにはそれらのための継ぎ目があります（例：`permissions.ts`、ストレージ非依存のサービス層、`assets`、`SearchIndexer`、Markdownレンダラーファクトリ）。

## 参考コード

`reference/wiki-main/`（Wiki.js v2）と`reference/wiki-vega/`（Wiki.js v3）は学習用にローカルでチェックアウト可能で**gitignore対象**です—このプロジェクトの一部ではありません。Wiki.jsはAGPL-3.0ライセンスで、このプロジェクトはコードをコピーせず、設計から学んでいます。