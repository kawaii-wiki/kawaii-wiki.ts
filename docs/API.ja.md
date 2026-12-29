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
| `POST /api/spaces/{key}/import` | エクスポートの `pages` と `bases`。任意で `conflictPolicy`（`upsert`、`skip`） |
| `GET /api/admin/personal-spaces` | 停止したアカウントの個人スペース |
| `POST /api/admin/personal-spaces/{key}/hand-over`、`DELETE /api/admin/personal-spaces/{key}` | ページを `toPath` へ移すか、スペースを完全に削除 |

`GET /api/spaces` の `key`、`pages`、`updatedAt` はこれまでと同じで、ほかの項目が加わりました。`pages` は呼び出した人が読めるページの数なので、`0` のこともあります。`role` は呼び出した人のロールです。一部のページだけを読める場合は `null` になります。開けないスペースへの応答は、存在しないスペースと同じ `404` です。フルアクセスを持つ最後の人を外そうとすると、`409` を返します。

`POST /api/page/move` と `POST /api/page/copy` に `subtree: true` を付けると、下位のページも対象になり、応答の `pages` に全ページが入ります。`subtree` 付きの移動は、すべて移すか、何も移さないかのどちらかです。`POST /api/page/move/preview` と `POST /api/page/copy/preview` は同じ本文を受け取り、何も変更しません。移動のプレビューには、対象のページ（`pages`）、下位のページの数（`subpages`）、妨げになるもの（`conflicts`、`refused`）、ほかのページにあるリンク（`links`）、読める人や編集できる人の増減（`access`）、公開リンクが使えなくなるページ（`shares`）、データベースの行ではなくなるページ（`endedRows`）が入ります。`links` には、リンクが書き換わるページ（`rewritten`）、新しいパスへ転送される古いパスのまま残るページ（`redirected`）、リンクが切れるページ（`broken`）が入ります。

`POST /api/assets` には、ファイルを使うページの `path` を指定できます。メンバーのみのスペースと個人スペースのページには、必ず指定してください。指定すると、ファイルは最初からそのスペースのものになります。指定しない場合、どのページでもまだ使われていないファイルは、サイト全体のものとして扱われます。このアップロードには、サイトでの `asset:write` が必要です。スペースでのロールだけではできません。`GET /api/redirects` にも、同じようにサイトでの `page:update` が必要です。

`GET /api/export/site` には、メンバーと設定を含む `spaces` と、`personalSpaces` が入ります。`personalSpaces` は、`personalSpaces=include` を付けて呼び出さない限り `left-out` です。`POST /api/import/site` は `spaces` を受け取り、復元したスペースと、見つからなかったメンバー（`skippedMembers`）を返します。

だれが何を読めるか、編集できるかが変わると、イベントストリームに `{"type":"access:changed"}` が届きます。何が変わったかは含まれません。表示中の内容を読み込み直してください。

Webhookと自動化ルールには、`space.created`、`space.updated`、`space.archived`、`space.unarchived`、`space.deleted`、`space.restored`、`space.purged` が届きます。個人スペースとそのページについては、何も届きません。

## 破壊的変更

破壊的変更は新しいメジャーアプリケーションリリースを必要とします。バージョン管理されたWebhookペイロードは、新しいペイロードバージョンを独立して導入でき、古いサポートされているバージョンは変更履歴に記載されたままです。