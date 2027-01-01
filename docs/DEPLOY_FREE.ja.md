<!-- i18n: language-switcher -->
[English](DEPLOY_FREE.md) | [日本語](DEPLOY_FREE.ja.md)

# 無料で公開する (Render + Neon)

どちらもカードの登録が要らないので、請求は発生しません。代わりに待ち時間があります。15 分アクセスがないとサーバーが休止し、次に開くときに起きるまで待たされます。

| 役割 | サービス | 無料の範囲 |
| --- | --- | --- |
| サーバー | [Render](https://render.com/docs/free) の Free web service | 月 750 時間、512MB、ディスクなし |
| データベース | [Neon](https://neon.com/docs/introduction/plans) の Postgres | 1GB、月 100 compute 時間 |
| 添付ファイル | [Neon のオブジェクトストレージ](https://neon.com/docs/storage/overview) | 5GB |

## 手順

1. Neon で、**Object storage** を有効にして非公開のバケットを 1 つ持つプロジェクトを作ります。リージョンは Singapore にします (`render.yaml` のサーバーも Singapore です。読む人が別の地域なら両方変えます。オブジェクトストレージは使えないリージョンがあります)。
2. [Deploy to Render](https://render.com/deploy?repo=https://github.com/kawaii-wiki/kawaii-wiki.ts) を開き、次を入力します。バケット名以外は、Neon の **Connect** に表示されます。

   | 名前 | Neon のどの値か |
   | --- | --- |
   | `DATABASE_URL` | Postgres database の接続文字列。**Connection pooling を切る** |
   | `R2_ENDPOINT` | Storage の `.env` にある `AWS_ENDPOINT_URL_S3` |
   | `R2_ACCESS_KEY_ID` | Storage の `.env` にある `AWS_ACCESS_KEY_ID` |
   | `R2_SECRET_ACCESS_KEY` | Storage の `.env` にある `AWS_SECRET_ACCESS_KEY` |
   | `R2_BUCKET` | 作ったバケットの名前 |

3. **サイトが開いたら、すぐに自分のアカウントを登録してください。** 最初に登録した人が、誰であっても管理者になります。
4. Environment に `KAWAII_WIKI_PUBLIC_ORIGIN` を足し、Render に表示されたアドレス (`https://….onrender.com`) を入れます。パスキー、シングルサインオン、メール内のリンクに必要です。

## 知っておくこと

- Render か Neon の無料の範囲を使い切ると、その部分は翌月まで止まります。
- Render の無料サービスは、ポート 25・465・587 でメールを送れません。
- 更新するには、サービスの画面から最新のイメージをもう一度デプロイします。`:1` タグは互換性のある 1.x に追従します。

## ほかのサービスを使う

Neon の Postgres の代わりに Turso、Neon のオブジェクトストレージの代わりに path-style のアドレスを使える S3 互換ストレージ (Cloudflare R2 など) も使えます。R2 は支払い方法の登録が必要です。Turso への接続は libSQL の組み込みレプリカで、ここでは手元の libSQL でだけテストしていて、Turso Cloud では確かめていません。

### 現在のサポート状況

| サーフェス | ステータス |
| --- | --- |
| SQLite データベース | サポートされており、`DATABASE_DRIVER=sqlite` で引き続きデフォルトです。 |
| ローカルアセット | サポートされており、`ASSET_STORAGE=local` で引き続きデフォルトです。 |
| R2 アセット | サーバーのアセットストレージアダプターを通じてサポートされています。 |
| ローカル libSQL | `DATABASE_DRIVER=libsql` とローカルの `file:` または `:memory:` URL でサポートされています。 |
| Turso/libSQL | libSQL 埋め込みレプリカとしてサポート：サーバーはローカルのレプリカファイルを開き、リモートの Turso URL と同期します。 |
| PostgreSQL | `DATABASE_DRIVER=postgres` と `DATABASE_URL` でサポート。スキーマは起動時にマイグレーションされます。 |
| MySQL | `DATABASE_DRIVER=mysql` と `DATABASE_URL` でサポート。スキーマは起動時にマイグレーションされます。 |

### Turso と R2

Render Free のウェブサービスは耐久性のあるローカルディスクを提供しません。データベースには Turso を、アップロードされたアセットには R2 を使用してください：

```env
NODE_ENV=production
JWT_SECRET=replace-with-a-long-random-secret

DATABASE_DRIVER=libsql
LIBSQL_URL=libsql://your-database.turso.io
LIBSQL_AUTH_TOKEN=your-turso-token
# 任意。デフォルトは DATA_DIR/kawaii-wiki.ts-libsql-replica.db です。
LIBSQL_REPLICA_PATH=/tmp/kawaii-wiki.ts-libsql-replica.db

ASSET_STORAGE=r2
ASSET_PUBLIC_BASE_URL=https://cdn.example.com/assets
R2_ACCOUNT_ID=your-cloudflare-account-id
R2_ACCESS_KEY_ID=your-r2-access-key
R2_SECRET_ACCESS_KEY=your-r2-secret-key
R2_BUCKET=kawaii-wiki.ts-assets
```

レプリカファイルは Render Free 上で一時的なものかもしれません。耐久性のある側はリモートの Turso データベースです。`db:reset` はローカルのレプリカファイルのみを削除し、リモートの Turso データベースは決して削除しません。

### ローカル libSQL

Turso の認証情報なしで libSQL パスをテストするにはこちらを使います：

```env
DATABASE_DRIVER=libsql
LIBSQL_URL=file:./data/kawaii-wiki.ts-libsql.db
```

同じマイグレーション、FTS5 検索、ページ書き込み、コメント、権限、Webhook、パスキー認証チャレンジのストレージが libSQL 互換の生クライアントを通じて動作します。

### R2 アセット

R2 は SQLite または libSQL のどちらでも使用可能です：

```env
ASSET_STORAGE=r2
ASSET_PUBLIC_BASE_URL=https://cdn.example.com/assets
R2_ACCOUNT_ID=your-cloudflare-account-id
R2_ACCESS_KEY_ID=your-r2-access-key
R2_SECRET_ACCESS_KEY=your-r2-secret-key
R2_BUCKET=kawaii-wiki.ts-assets
```

カスタムの S3 互換エンドポイントが必要な場合は `R2_ACCOUNT_ID` の代わりに `R2_ENDPOINT` を使用してください。

## 運用上の注意

- 最初の起動前に `bun --filter '@kawaii-wiki/server' db:migrate` を実行するか、サーバーに起動時のマイグレーションを任せてください。
- 最初の管理者を作成するために一度だけ `bun --filter '@kawaii-wiki/server' db:seed` を実行してください。
- `KAWAII_WIKI_PUBLIC_ORIGIN` はユーザーが開く HTTPS URL に設定したままにしてください。パスキーや OIDC リダイレクトはこれに依存します。
- 公開オリジンのホスト名が WebAuthn のリライイングパーティ ID と異なる場合を除き、`PASSKEY_RP_ID` は設定しないでください。
- マルチインスタンスのリアルタイム同期には `KAWAII_WIKI_EVENT_BUS=db` を維持してください。ページ変更イベントは共有データベースに保存されます。
