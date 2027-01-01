<!-- i18n: language-switcher -->
[English](API.md) | [日本語](API.ja.md)

# HTTP API契約

kawaii-wiki.ts 1.xでは、`/api`以下のHTTPルートを公開インテグレーションのインターフェースとして扱います。インタラクティブなドキュメントは`/api/docs`で提供され、生成されたOpenAPIドキュメントは`/api/docs/openapi.json`で利用可能です。Elysiaルート内のランタイムスキーマと`@kawaii-wiki/server`でエクスポートされるTypeScript契約が真の情報源となります。

GraphQLはまだ1.x契約の一部ではないため、インテグレーションはRESTルートを使用すべきです。これにより、ロールチェック、ページルール、レート制限、監査動作がウェブアプリと同一に保たれます。

## 安定性ポリシー

1.xリリースライン内では：

- 既存のルートメソッド、必須リクエストフィールド、レスポンスフィールドは削除または名前変更されません；
- 新しいオプションのリクエストフィールド、レスポンスフィールド、ルート、列挙値はマイナーリリースで追加されることがあります；
- セキュリティ修正により、常に無効または安全でなかった入力が拒否される場合があります；
- 廃止予定は、次のメジャーリリースでの削除前に少なくとも1つのマイナーリリースの間、変更履歴に記載されます。

クライアントはまだ理解していない未知のレスポンスフィールドや列挙値を無視すべきです。ブラウザ専用セットアップ、OAuthコールバック、リアルタイム、静的アセットのルートは、テストはされているもののOpenAPIドキュメントから除外される場合があります。

APIキーは`Authorization: Bearer <key>`を使用し、割り当てられたロールによって制限されます。セッションJWTも同じヘッダーを使用しますが、バンドルされたウェブアプリ向けです。いずれの認証情報もURLに含めてはいけません。Webhookペイロードには独自の明示的な`version`フィールドとHMAC署名契約があります。

メンバーは、プロフィールページで個人用APIキーを作れます。使えるのは`/api/mcp`の[MCPサーバー](MCP.ja.md)だけで、その契約は別に定めています。ほかのルートでは、未知の認証情報として扱います。

ほかの人の編集を上書きしないためには、読み込んだ版の `updatedAt` を `PUT /api/page` の `expectedUpdatedAt` に指定します。その後にページが変更されていた場合は、エラー種別 `conflict` の `409` を返します。もう一度読み込んでから変更を反映してください。この項目を省略すると、最後の保存が優先されます。

ページの一覧（`GET /api/pages`、`/api/pages/popular`、`/api/users/{id}/profile`）は、ページ全体を返します。`fields=summary` を付けると `content`、`renderedHtml`、`toc` を省き、応答が大幅に小さくなります。一度に返すのは最大1,000件です。続きは `limit`、`offset` と、応答の `total` を使って読み込んでください。

`GET /api/search` はページと添付ファイルを検索します。`type=page` または `type=attachment` でどちらかに、`fileType=pdf` または `fileType=docx` でファイル形式に絞り込めます。ファイル内で見つかった結果には `attachment`（`id`、`filename`、`mime`、`url`）が付き、ほかの項目はそのファイルを使っているページを表します。結果、抜粋、`total` の対象は、呼び出した人が読めるページで使われ、かつダウンロードできるファイルだけです。`pathPrefix`、`label`、`spaceKey` などの絞り込みは、そのページに適用されます。

データベースの行は、値に書かれた言葉でも見つかります。その結果は `kind: "property"` で、抜粋には `状態: <mark>保留</mark>` のように値の名前が入ります。行と、データベースがあるページの両方を読める人だけに返ります。詳しくは[検索で行を見つける](BASES.ja.md#検索で行を見つける)を参照してください。

管理者は `GET /api/admin/attachment-texts`（`state`、`limit`、`offset`）で、ファイルごとの本文の状態を確認できます。`state` は `pending`、`done`、`no-text`、`encrypted`、`corrupt`、`too-large`、`failed` のいずれかで、補足があるときは `reason` に理由が入ります。`POST /api/admin/attachment-texts/retry` に `assetIds`（最大100件）または `states` を送ると、ファイルをもう一度読み取ります。

## データベース

データベース(Base)は、行がページになっている表です。経路、値とフィルターの形、問い合わせの上限は[BASES.ja.md](BASES.ja.md)にまとめています。上の安定性ポリシーに従います。`GET /api/pages`は行もほかのページと同じように返し、`rows=exclude`を付けると除きます。

## ページのレビュー

ページの `status` は、これまでどおり編集者が設定します。レビューの状態はそれとは別に、`GET /api/page` の `review` に入ります。一度もレビューに出していないページでは `null` です。

| `review.state` | 意味 |
| --- | --- |
| `draft` | 未承認。取り下げか取り消しのあと、または `outdated: true` ならその後に変更あり |
| `in-review` | 承認待ち |
| `changes-requested` | 修正の依頼あり。修正したあと、もう一度レビューに出す |
| `approved` | 承認済みで、まだ公開していない |
| `verified` | 承認済みで、公開中 |
| `expired` | 承認の期限切れ |

`review.revisionId` は、レビューに出した版です。状態が承認済みなら、承認した版でもあります。サーバーは読み込みのたびに、この版の題名、説明、本文を今のページと比べます。違いがあれば、だれが何で変更したかに関係なく、承認は無効になります。

| ルート | 用途 |
| --- | --- |
| `GET /api/page/review?path=` | レビューの状態。ページに関わる人には、判断の内容とできる操作も返す |
| `GET /api/page/review/reviewers?path=` | ページをレビューできる人とグループ |
| `POST /api/page/review/submit` | `path`。任意で `expectedUpdatedAt`、`reviewers`、`message` |
| `POST /api/page/review/approve` | `path`、`revisionId`。任意で `comment` |
| `POST /api/page/review/request-changes` | `path`、`revisionId`、`comment` |
| `POST /api/page/review/withdraw` | `path`。任意で `revisionId`、`comment` |
| `POST /api/page/review/revoke` | `path`、`comment`。任意で `revisionId` |
| `GET /api/reviews/waiting` | ログイン中の人のレビュー待ちページ |
| `GET /api/admin/reviews` | 全ページの一覧。`show`（`all`、`verified`、`unverified`、`stale`）、`state`、`spaceKey`、`ownerId`、`limit`、`offset` で絞り込む |
| `GET`・`POST /api/admin/review-policies`、`DELETE /api/admin/review-policies/{id}` | パスごとのルール。`POST` に `id` を付けると変更になる |

レビューに出すことと取り下げには `page:update`、ほかの判断には `page:review` の権限が必要です。編集者と管理者は両方を持ち、ページルールでパスごとに許可や拒否ができます。承認は人が行うものなので、APIキーはレビューを読めますが、提出や判断はできません。途中でページかレビューが変わっていた場合、判断は `409` になります。

Webhookと自動化ルールには、`page.review_submitted`、`page.review_approved`（最後の承認で1回）、`page.review_changes_requested`、`page.review_withdrawn`、`page.review_revoked`、`page.review_expiring`、`page.review_expired`、`page.review_outdated` のイベントが届きます。最後のイベントは、承認したページが変更されたときに送ります。失敗のあとに送り直すイベントは `id` が同じで、各Webhookには1回だけ配信します。

`GET /api/export/site` は、ページごとの `reviews` に承認した人の名前も含めます。`POST /api/import/site` で取り込むと、元のWikiのアドレスと一緒に `GET /api/page/review` の `external` に表示されます。書き出した元のWikiに戻した場合も含めて、ページの承認にはなりません。

## スペース

ロールと個人スペースの扱いは[スペース](SPACES.ja.md)で説明しています。スペースのキーは、ページのパスの先頭部分で、そのスペースのページの `spaceKey` と同じです。だれも設定していないスペースでも、パスの先頭部分をそのままキーとして使えます。

| ルート | 用途 |
| --- | --- |
| `GET /api/spaces` | 呼び出した人が開けるスペース。`limit` と `offset` を指定できる。`state=deleted` なら、復元できる削除済みのスペース |
| `POST /api/spaces` | `name`。任意で `key`、`description`、`icon`、`access`（`site`、`members`）、`publicSharing`、`aiPolicy`（`off`、`local`、`any`） |
| `POST /api/spaces/personal` | 呼び出した人の個人スペース。なければ作る。任意で `name` |
| `PUT /api/spaces/order` | 一覧の順に並べた `keys`。管理者だけ |
| `GET`・`PATCH /api/spaces/{key}` | 1つのスペース。`PATCH` には `key` を除く `POST` の項目と `ownerId` を指定できる。`access` を `members` に変えると、同じリクエストで `publicSharing` を `true` にしない限り、公開リンクはオフになる |
| `POST /api/spaces/{key}/archive`・`/unarchive`・`/restore`、`DELETE /api/spaces/{key}` | 状態の変更 |
| `DELETE /api/spaces/{key}/purge` | 削除済みのスペースを、ページごと完全に削除。サイト全体に公開していないスペースでは、ファイルと、外に移ったページがそこにあったときの版も削除 |
| `GET`・`PUT`・`DELETE /api/spaces/{key}/members` | `subjectType`（`everyone`、`group`、`user`）、`subjectId`。`PUT` には `role`（`viewer`、`editor`、`full`）も指定 |
| `GET /api/spaces/{key}/candidates` | メンバーに追加できる人とグループ |
| `GET /api/spaces/{key}/export` | スペースとそのページ。`format=zip` なら、ファイルも含むアーカイブ |
| `POST /api/spaces/{key}/import` | エクスポートの `pages`（コメントの `comments` を含む）と `bases`。任意で `conflictPolicy`（`upsert`、`skip`） |
| `GET /api/admin/personal-spaces` | 停止したアカウントの個人スペース |
| `POST /api/admin/personal-spaces/{key}/hand-over`、`DELETE /api/admin/personal-spaces/{key}` | ページを `toPath` へ移すか、スペースを完全に削除 |

`GET /api/spaces` の `key`、`pages`、`updatedAt` はこれまでと同じで、ほかの項目が加わりました。`pages` は呼び出した人が読めるページの数なので、`0` のこともあります。`role` は呼び出した人のロールです。一部のページだけを読める場合は `null` になります。開けないスペースへの応答は、存在しないスペースと同じ `404` です。フルアクセスを持つ最後の人を外そうとすると、`409` を返します。

`POST /api/page/move` と `POST /api/page/copy` に `subtree: true` を付けると、下位のページも対象になり、応答の `pages` に全ページが入ります。`subtree` 付きの移動は、すべて移すか、何も移さないかのどちらかです。`POST /api/page/move/preview` と `POST /api/page/copy/preview` は同じ本文を受け取り、何も変更しません。移動のプレビューには、対象のページ（`pages`）、下位のページの数（`subpages`）、妨げになるもの（`conflicts`、`refused`）、ほかのページにあるリンク（`links`）、読める人や編集できる人の増減（`access`）、公開リンクが使えなくなるページ（`shares`、同じスペースの中での移動も含む）、データベースの行ではなくなるページ（`endedRows`）が入ります。`links` には、リンクが書き換わるページ（`rewritten`）、新しいパスへ転送される古いパスのまま残るページ（`redirected`）、リンクが切れるページ（`broken`）が入ります。どちらのプレビューにも `restrictionProblem` があります。`null` か、ページの閲覧制限が一緒に移れない理由です。`space` は、呼び出した人が管理していないスペース全体にかかることを示し、移動やコピーは `403` になります。`pages` は、移動先にすでにあるページにもかかることを示し、`422` になります。

`POST /api/assets` には、ファイルを使うページの `path` を指定できます。メンバーのみのスペースと個人スペースのページには、必ず指定してください。指定すると、ファイルは最初からそのスペースのものになります。指定しない場合、どのページでもまだ使われていないファイルは、サイト全体のものとして扱われます。このアップロードには、サイトでの `asset:write` が必要です。スペースでのロールだけではできません。`GET /api/redirects` にも、同じようにサイトでの `page:update` が必要です。

`GET /api/export/site` には、メンバーと設定を含む `spaces` と、`personalSpaces` が入ります。`personalSpaces` は、`personalSpaces=include` を付けて呼び出さない限り `left-out` です。`POST /api/import/site` は `spaces` を受け取り、復元したスペースと、見つからなかったメンバー（`skippedMembers`）を返します。

だれが何を読めるか、編集できるかが変わると、イベントストリームに `{"type":"access:changed"}` が届きます。何が変わったかは含まれません。表示中の内容を読み込み直してください。

Webhookと自動化ルールには、`space.created`、`space.updated`、`space.archived`、`space.unarchived`、`space.deleted`、`space.restored`、`space.purged` が届きます。個人スペースとそのページについては、何も届きません。

## ブラウザーでのファイル

セッショントークンを付けて `POST /api/auth/asset-session` を送ると `204` を返し、
ヘッダーなしで `/assets/*` を読める Cookie を設定します。Web アプリはサインインの後に
この Cookie を受け取ります。`DELETE /api/auth/asset-session` で削除します。詳しくは
[ブラウザーでのファイル](PAGE_ACCESS.ja.md#ブラウザーでのファイル)を参照してください。

## ページの制限と公開リンク

`/api/page/access`、`/api/page/share`、`/api/shared/{token}` の各ルートと、制限した
ページが対象外の人にどう応答するかは、[ページの制限と公開リンク](PAGE_ACCESS.ja.md#api)
にまとめています。`GET /api/pages` は、制限が効いているページに `restricted: true` を
付けます。サイトとスペースのエクスポートは `restrictions` を含み、インポートで
受け取ります。

## 同期ブロック

`/api/synced-blocks` のルートと応答は[同期ブロック](SYNCED_BLOCKS.ja.md#api)にまとめて
います。`GET /api/page` とページ一覧は、ブロックへの参照を保存されたまま返します。
`renderedHtml` にはブロックの本文ではなく、表示する場所だけが入ります。
`GET /api/export/page?format=markdown` は `synced=references`(既定)か
`synced=expand` を受け取り、ページがブロックを参照する場合は `x-synced-blocks`
ヘッダーを付けます。

## シングルサインオンとプロビジョニング

[SAML、LDAP、SCIM](ENTERPRISE_AUTH.ja.md)により、`GET /api/auth/discovery?email=`、
`POST /api/auth/ldap/{provider}/login`(応答は `/api/auth/login` と同じ)、ブラウザー
向けの `/api/auth/saml/{provider}/metadata`、`acs`、`finish`、管理者向けの
`/api/admin/identity` が加わります。`GET /api/auth/providers` は、新しいプロバイダーを
`kind` が `saml` か `ldap` として返します。SCIM 2.0は `/scim/v2` にあり、`/api` の
規則ではなくRFC 7643と7644に従い、エラー形式もそれに合わせます。

## インポートジョブ

変更内容の確認と取り消しができ、バックグラウンドで動くインポートのルートは `/api/admin/migrations` 以下にあります。詳しくは [MIGRATION.ja.md](MIGRATION.ja.md#http-api) を参照してください。上の安定性方針に従います。`code`、`reason`、アイテムの `metadata` には、新しい値が加わることがあります。

`GET /api/export/site` は、ページごとの `origins` に、インポート元、そこでのID、インポートした本文のハッシュ、インポートした日時を含めます。`POST /api/import/site` はこれを受け取ります。そのため、同じインポート元の新しい版で、あとからそのページを更新できます。インポート後に変更したページは、変更済みとして扱います。

## Base を Notion に送る

管理者向け: `GET /api/admin/bases/{id}/notion` (送信の状態とレポート)、`token` と `parent` を渡す
`POST …/notion/preview`、さらにプレビューの `confirm` を渡す `POST …/notion/send`、送信を止める
`POST …/notion/stop`。
[NOTION.ja.md](NOTION.ja.md#base-を-notion-に送る) を参照してください。

## コメント

コメントの対象は、ページ全体、1つのブロック（見出し、段落、リスト項目、表、コード、埋め込み）、ブロック内の語句のいずれかです。スレッドは、コメントとその返信をまとめたものです。返信への返信はありません。

| ルート | 用途 |
| --- | --- |
| `GET /api/page/comments?path=` | 古い順のすべてのコメントと、呼び出した人ができること（`policy`）。[アーカイブしたスペース](SPACES.ja.md)のコメントは、だれも変更できない（`archived: true`） |
| `POST /api/page/comments` | `path`、`body`。任意で、返信なら `threadId`、場所を指すなら `anchor` |
| `PUT /api/page/comments/{id}` | `body` |
| `POST /api/page/comments/{id}/resolve`、`/reopen` | スレッドを解決する、再開する |
| `PUT /api/page/comments/{id}/anchor` | スレッドを別の場所に付け直す |
| `DELETE /api/page/comments/{id}` | 削除。返信のある最初のコメントは、本文だけを消して残す（`deleted: true`） |
| `GET /api/mentions?path=&q=&in=` | メンションできる人とページ。`in` は `page` か `comment` |

場所は `blockId` で送り、語句を指すときは `exact` に語句、`prefix` と `suffix` に前後の文字を入れます。ブロックのIDは、見出しならそのID、ほかのブロックなら本文のハッシュです。`@kawaii-wiki/core` の `annotateBlocks` が、表示用のHTMLに付けます。知らない `blockId` の場合は、ページ全体から `exact` を探します。引用はサーバーがページから取り出します。保存済みのページに語句がなければ `409` を返します。

応答の `anchor` は、ページ全体へのコメントなら `null` です。`state` の意味は次のとおりです。

- `attached`：対象の文章が元のまま残っている
- `changed`：残っているが、コメントを書いたときとは変わっている
- `detached`：なくなった。コメントは残り、対象だった語句は `quote` で分かる

場所は、共同編集や過去の版の復元も含めて、ページのすべての変更に追従します。場所を失ったスレッドも、同じ文章が戻れば元の場所に戻ります。

コメントを読めるのは、**今**そのページを読める人だけです。ほかの人には、書いた本人にもコメントが存在しないものとして応答し、そのコメントの通知も一覧に出しません。ページのルールや権限の設定で `comment:read` を拒否すると、読めるページでもコメントだけを隠せます。一覧は `visible: false` と空の配列になり、検索にも出ず、コメントの変更には `403` を返します。コメントの投稿は `comment:write` だけで決まります。

メンションは、アカウントかページを1つに特定するリンクとして保存します（`[@名前](/_u/{userId})`、`[題名](/path)`）。手で入力した `@名前` は、コメントを読める人のうち、ちょうど1人に当てはまるときだけ有効です。`mentionedUsers` は、コメントでメンションされた人の一覧です。`mentions` には、手で入力された名前と、一覧から選ばれた人の名前が同じ形（`ana.silva`）で入ります。メールアドレスになっている名前は含みません。通知は1つのコメントにつき1人1件で、編集したときは、新しくメンションされた人にだけ届きます。1つのコメントでメンションできるのは20人までです。

1人が1つのアドレスから1分間にできるのは、コメントの投稿が10件、変更が10件までです。アカウントのない人は、同じアドレスの全員で合わせて数えます。Webhookには `comment.created`、`comment.updated`、`comment.resolved`、`comment.reopened`、`comment.deleted` が届きます。コメントの本文と引用は含みません。

`GET /api/export/site` は、ページごとの `comments` に、スレッド、場所、解決の状態を含めます。`POST /api/import/site` はIDをそのまま使うため、同じバックアップをもう一度取り込んでも重複せず、だれにも通知しません。だれが書いたかをWikiが確かめられないため、取り込んだコメントには `importedAt` が付きます。

## 破壊的変更

破壊的変更は新しいメジャーアプリケーションリリースを必要とします。バージョン管理されたWebhookペイロードは、新しいペイロードバージョンを独立して導入でき、古いサポートされているバージョンは変更履歴に記載されたままです。