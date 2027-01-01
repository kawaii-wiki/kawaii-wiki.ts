/**
 * Upgrades a wiki from the previous release and takes it back again, on one database:
 *
 *   bun scripts/test-upgrade.ts sqlite|libsql|postgres|mysql|mariadb [previous-tag]
 *
 * The server of the previous release fills an empty database. After a backup, the server of this
 * tree upgrades it and has to answer everything as before. Then the backup is restored and the
 * previous release runs on it again: the way back that docs/UPGRADING.md describes. Needs git with
 * the release tags, and Docker for every database but SQLite.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DRIVERS = ['sqlite', 'libsql', 'postgres', 'mysql', 'mariadb'] as const
type Driver = (typeof DRIVERS)[number]

const driver = process.argv[2] as Driver
if (!DRIVERS.includes(driver)) throw new Error(`Usage: bun scripts/test-upgrade.ts ${DRIVERS.join('|')} [previous-tag]`)

const root = join(import.meta.dir, '..')
const work = mkdtempSync(join(tmpdir(), `kawaii-wiki-upgrade-${driver}-`))
const data = join(work, 'data')
const backup = join(work, 'backup')
const container = `kawaii-wiki-upgrade-${driver}-${process.pid}`

const run = (command: string[], options: { cwd?: string; input?: Uint8Array } = {}): Buffer => {
  const done = Bun.spawnSync(command, { cwd: options.cwd ?? root, stdin: options.input ?? 'ignore', stdout: 'pipe', stderr: 'pipe' })
  if (done.exitCode !== 0) throw new Error(`${command.join(' ')}\n${done.stderr.toString()}${done.stdout.toString()}`)
  return done.stdout
}
const docker = (...args: string[]): Buffer => run(['docker', ...args])
const exec = (command: string[], input?: Uint8Array): Buffer => run(['docker', 'exec', ...(input ? ['-i'] : []), container, ...command], { input })

const until = async (what: string, ready: () => boolean | Promise<boolean>, seconds = 120): Promise<void> => {
  const end = Date.now() + seconds * 1000
  for (;;) {
    try {
      if (await ready()) return
    } catch (error) {
      if (Date.now() > end) throw new Error(`${what} did not come up`, { cause: error })
    }
    if (Date.now() > end) throw new Error(`${what} did not come up`)
    await Bun.sleep(500)
  }
}

const freePort = (): number => {
  const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const { port } = server
  server.stop(true)
  return port
}

/** One database server, with the backup and restore that docs/UPGRADING.md names for it. */
interface Database {
  /** What the wiki server is started with. */
  readonly env: Record<string, string>
  backup(): Promise<void>
  restore(): Promise<void>
  /** Fails when a column or an index that this tree declares is missing. */
  verify?(): Promise<void>
}

const published = (port: string): string => docker('port', container, port).toString().trim().split('\n')[0]!.split(':').at(-1)!

const sqlite = async (): Promise<Database> => ({
  env: { DATABASE_DRIVER: 'sqlite', DATABASE_PATH: join(data, 'wiki.sqlite') },
  // The whole data directory, with the wiki stopped.
  backup: async () => { cpSync(data, join(backup, 'data'), { recursive: true }) },
  restore: async () => {
    rmSync(data, { recursive: true, force: true })
    cpSync(join(backup, 'data'), data, { recursive: true })
  },
})

const libsql = async (): Promise<Database> => {
  const image = process.env.LIBSQL_TEST_IMAGE ?? 'ghcr.io/tursodatabase/libsql-server:3ec6803'
  // A fixed port: the restored server has to be where the wiki looks for it.
  const port = freePort()
  const create = ['create', '--name', container, '--publish', `127.0.0.1:${port}:8080`, '--env', 'SQLD_NODE=primary', image]
  const up = async (): Promise<void> => {
    docker('start', container)
    await until('libSQL', async () => (await fetch(`http://127.0.0.1:${port}/health`)).ok)
  }
  docker(...create)
  await up()
  return {
    env: { DATABASE_DRIVER: 'libsql', LIBSQL_URL: `http://127.0.0.1:${port}` },
    backup: async () => {
      docker('stop', container)
      docker('cp', `${container}:/var/lib/sqld/.`, join(backup, 'sqld'))
      cpSync(join(data, 'assets'), join(backup, 'assets'), { recursive: true })
      await up()
    },
    restore: async () => {
      docker('rm', '-f', '-v', container)
      docker(...create)
      docker('cp', `${join(backup, 'sqld')}/.`, `${container}:/var/lib/sqld`)
      await up()
      // The data directory holds only copies of the primary, which are now ahead of it.
      rmSync(data, { recursive: true, force: true })
      cpSync(join(backup, 'assets'), join(data, 'assets'), { recursive: true })
    },
  }
}

const assets = {
  save: (): void => { cpSync(join(data, 'assets'), join(backup, 'assets'), { recursive: true }) },
  load: (): void => {
    rmSync(data, { recursive: true, force: true })
    cpSync(join(backup, 'assets'), join(data, 'assets'), { recursive: true })
  },
}

const postgres = async (): Promise<Database> => {
  docker('run', '--detach', '--name', container, '--publish', '127.0.0.1::5432',
    '--env', 'POSTGRES_USER=wiki', '--env', 'POSTGRES_PASSWORD=wiki', '--env', 'POSTGRES_DB=wiki',
    process.env.POSTGRES_TEST_IMAGE ?? 'postgres:17-alpine')
  // Over TCP: while it sets itself up, the image answers on its socket only.
  await until('PostgreSQL', () => { exec(['pg_isready', '-h', '127.0.0.1', '-U', 'wiki', '-d', 'wiki']); return true })
  const url = `postgres://wiki:wiki@127.0.0.1:${published('5432')}/wiki`
  const dump = join(backup, 'wiki.dump')
  return {
    env: { DATABASE_DRIVER: 'postgres', DATABASE_URL: url, DATABASE_SSL: 'false' },
    backup: async () => {
      writeFileSync(dump, exec(['pg_dump', '-U', 'wiki', '--format=custom', 'wiki']))
      assets.save()
    },
    restore: async () => {
      exec(['dropdb', '-U', 'wiki', '--force', 'wiki'])
      exec(['createdb', '-U', 'wiki', 'wiki'])
      exec(['pg_restore', '-U', 'wiki', '--exit-on-error', '-d', 'wiki'], await Bun.file(dump).bytes())
      assets.load()
    },
    verify: async () => {
      const { createPostgresClient } = await import('../apps/server/src/db/postgres/client.ts')
      const { verifyPostgresSchema } = await import('../apps/server/src/db/postgres/migrate.ts')
      const client = createPostgresClient({ driver: 'postgres', url, ssl: false, maxConnections: 1 })
      try { await verifyPostgresSchema(client.sql) } finally { await client.close() }
    },
  }
}

const mysql = async (flavour: 'mysql' | 'mariadb'): Promise<Database> => {
  const image = flavour === 'mysql' ? process.env.MYSQL_TEST_IMAGE ?? 'mysql:8' : process.env.MARIADB_TEST_IMAGE ?? 'mariadb:11.4'
  const prefix = flavour === 'mysql' ? 'MYSQL' : 'MARIADB'
  const [client, dumper, admin] = flavour === 'mysql' ? ['mysql', 'mysqldump', 'mysqladmin'] : ['mariadb', 'mariadb-dump', 'mariadb-admin']
  docker('run', '--detach', '--name', container, '--publish', '127.0.0.1::3306',
    '--env', `${prefix}_ROOT_PASSWORD=wiki`, '--env', `${prefix}_DATABASE=wiki`, image)
  await until(flavour, () => { exec([admin!, 'ping', '-h', '127.0.0.1', '-u', 'root', '-pwiki', '--silent']); return true }, 180)
  // MySQL 8 takes a password over TLS only until it knows it; its certificate is its own.
  const tls = flavour === 'mysql' ? `?ssl=${encodeURIComponent('{"rejectUnauthorized":false}')}` : ''
  const url = `mysql://root:wiki@127.0.0.1:${published('3306')}/wiki${tls}`
  const dump = join(backup, 'wiki.sql')
  return {
    env: { DATABASE_DRIVER: 'mysql', DATABASE_URL: url, DATABASE_SSL: 'false' },
    backup: async () => {
      writeFileSync(dump, exec([dumper!, '-uroot', '-pwiki', '--single-transaction', '--routines', '--triggers', 'wiki']))
      assets.save()
    },
    restore: async () => {
      exec([client!, '-uroot', '-pwiki', '-e', 'DROP DATABASE wiki; CREATE DATABASE wiki CHARACTER SET utf8mb4'])
      exec([client!, '-uroot', '-pwiki', 'wiki'], await Bun.file(dump).bytes())
      assets.load()
    },
    verify: async () => {
      const { createMysqlClient } = await import('../apps/server/src/db/mysql/client.ts')
      const { verifyMysqlSchema } = await import('../apps/server/src/db/mysql/migrate.ts')
      const connection = createMysqlClient({ driver: 'mysql', url, ssl: false, maxConnections: 1 })
      try { await verifyMysqlSchema(connection.pool) } finally { await connection.close() }
    },
  }
}

const databases: Record<Driver, () => Promise<Database>> = { sqlite, libsql, postgres, mysql: () => mysql('mysql'), mariadb: () => mysql('mariadb') }

/** The newest release that is not the commit under test. */
const previousRelease = (): string => {
  const here = new Set(run(['git', 'tag', '--points-at', 'HEAD']).toString().split('\n'))
  const tag = run(['git', 'tag', '--merged', 'HEAD', '--sort=-version:refname', '--list', 'v*'])
    .toString().split('\n').find((name) => /^v\d+\.\d+\.\d+$/.test(name) && !here.has(name))
  if (!tag) throw new Error('No earlier release tag. Fetch the history and the tags (git fetch --tags).')
  return tag
}

/**
 * The releases up to this one cannot start on MariaDB: their search index asks for a parser that
 * MariaDB does not have.
 */
const LAST_WITHOUT_MARIADB = 'v1.23.0'

/** What to upgrade from: the named tag, or the newest release that runs on the database. */
const startingPoint = (): string => {
  if (process.argv[3]) return process.argv[3]
  const tag = previousRelease()
  if (driver !== 'mariadb' || Bun.semver.order(tag.slice(1), LAST_WITHOUT_MARIADB.slice(1)) > 0) return tag
  console.log(`${driver}: no release up to ${LAST_WITHOUT_MARIADB} starts on MariaDB, so there is nothing to upgrade from yet. This run shows the backup and the way back with the committed tree alone.`)
  return 'HEAD'
}

const checkOut = (tag: string): string => {
  const directory = join(work, 'previous')
  mkdirSync(directory)
  const archive = join(work, 'previous.tar')
  run(['git', 'archive', '--format=tar', '--output', archive, tag])
  run(['tar', '-xf', archive, '-C', directory])
  run(['bun', 'install', '--frozen-lockfile'], { cwd: directory })
  return directory
}

// ---------------------------------------------------------------------------
// The wiki, over HTTP

const PASSWORD = 'correct horse battery staple'
let origin = ''

const call = async (token: string | null, method: string, path: string, body?: unknown): Promise<any> => {
  const form = body instanceof FormData
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined || form ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 500)}`)
  return text ? JSON.parse(text) : null
}

const signIn = async (name: string): Promise<string> =>
  (await call(null, 'POST', '/api/auth/login', { email: `${name}@example.com`, password: PASSWORD })).token

/** Runs a wiki from `directory` on the database while `work` lasts. */
const serving = async <T>(directory: string, database: Database, work_: () => Promise<T>): Promise<T> => {
  const port = freePort()
  origin = `http://127.0.0.1:${port}`
  const web = join(work, 'web')
  mkdirSync(web, { recursive: true })
  writeFileSync(join(web, 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>')
  const log = join(work, `server-${port}.log`)
  const server = Bun.spawn(['bun', 'apps/server/src/index.ts'], {
    cwd: directory,
    env: {
      PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? work, PORT: String(port), DATA_DIR: data, WEB_DIST_DIR: web,
      JWT_SECRET: 'upgrade-drill-secret-with-more-than-32-characters', ...database.env,
    },
    stdout: Bun.file(log), stderr: Bun.file(log.replace('.log', '.err')),
  })
  try {
    await until('The wiki', async () => {
      if (server.exitCode !== null) throw new Error(`The wiki stopped: ${await Bun.file(log.replace('.log', '.err')).text()}`)
      return (await fetch(`${origin}/api/health`)).ok
    })
    return await work_()
  } catch (error) {
    console.error((await Bun.file(log).text()).split('\n').slice(-30).join('\n'))
    console.error((await Bun.file(log.replace('.log', '.err')).text()).slice(-4000))
    throw error
  } finally {
    server.kill()
    await server.exited
  }
}

interface Seeded { readonly base: string; readonly rows: readonly string[]; readonly number: string; readonly asset: string }

const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (character) => character.charCodeAt(0))

const seed = async (): Promise<Seeded> => {
  const owner = (await call(null, 'POST', '/api/auth/register', { email: 'owner@example.com', name: 'Owner', password: PASSWORD })).token
  const reader = (await call(null, 'POST', '/api/auth/register', { email: 'reader@example.com', name: 'Reader', password: PASSWORD })).user.id
  await call(owner, 'POST', '/api/pages', { path: 'library', title: 'Library 図書館', content: 'zebrawood shelves', status: 'verified', labels: ['wood'] })
  await call(owner, 'PUT', '/api/page?path=library', { content: 'zebrawood shelves, second edition' })
  await call(owner, 'POST', '/api/page/comments', { path: 'library', body: 'Which shelf?' })
  const form = new FormData()
  form.set('file', new File([PNG], 'shelf.png', { type: 'image/png' }))
  const asset = (await call(owner, 'POST', '/api/assets', form)).url

  const { base } = await call(owner, 'POST', '/api/bases', {
    page: 'library',
    properties: [
      { name: 'Pages', type: 'number' },
      { name: 'Tag', type: 'select', config: { options: [{ id: 'new', name: 'New' }, { id: 'old', name: 'Old' }] } },
      { name: 'Due', type: 'date' },
      { name: 'Done', type: 'checkbox' },
      { name: 'Next', type: 'page' },
    ],
  })
  const [number, tag, due, done, next] = base.properties.map((property: { id: string }) => property.id)
  const rows: string[] = []
  for (const [title, values] of [
    ['First', { [number]: 100, [tag]: 'new', [due]: { start: '2026-12-29' }, [done]: true }],
    ['Secret', { [number]: 7 }],
    ['二冊目', { [number]: 200, [tag]: 'old' }],
  ] as const) {
    rows.push((await call(owner, 'POST', `/api/bases/${base.id}/rows`, { title, values })).row.id)
  }
  await call(owner, 'PATCH', `/api/bases/${base.id}/rows/${rows[2]}`, { values: { [next]: [rows[0]] } })
  await call(owner, 'POST', `/api/bases/${base.id}/views`, { name: 'By tag', type: 'board', config: { groups: [{ property: tag }] } })
  await call(owner, 'POST', '/api/admin/page-rules', { subjectType: 'user', subjectId: reader, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: 'library/secret' })
  return { base: base.id, rows, number, asset }
}

/** What the wiki says: everything that an upgrade must not change. */
const look = async ({ base, number, asset }: Seeded): Promise<Record<string, unknown>> => {
  const owner = await signIn('owner')
  const reader = await signIn('reader')
  const site = await call(owner, 'GET', '/api/export/site')
  const query = { count: true, sorts: [{ property: number, direction: 'asc' }] }
  return {
    pages: site.pages, bases: site.bases,
    all: await call(owner, 'POST', `/api/bases/${base}/query`, query),
    readable: await call(reader, 'POST', `/api/bases/${base}/query`, query),
    history: await call(owner, 'GET', '/api/page/history?path=library'),
    comments: (await call(owner, 'GET', '/api/page/comments?path=library')).comments,
    found: (await call(owner, 'GET', '/api/search?q=zebrawood')).hits?.map((hit: { path: string }) => hit.path),
    asset: [...new Uint8Array(await (await fetch(`${origin}${asset}`, { headers: { authorization: `Bearer ${owner}` } })).arrayBuffer())],
  }
}

/** Where `now` no longer says what `before` said. A newer release may say more. */
const lost = (before: unknown, now: unknown, path = 'answer'): string[] => {
  if (Array.isArray(before)) {
    if (!Array.isArray(now) || now.length !== before.length) return [`${path}: ${JSON.stringify(before).slice(0, 200)} is now ${JSON.stringify(now)?.slice(0, 200)}`]
    return before.flatMap((item, index) => lost(item, now[index], `${path}[${index}]`))
  }
  if (before && typeof before === 'object') {
    if (!now || typeof now !== 'object') return [`${path}: an object is now ${JSON.stringify(now)}`]
    return Object.entries(before).flatMap(([key, value]) => lost(value, (now as Record<string, unknown>)[key], `${path}.${key}`))
  }
  return Object.is(before, now) ? [] : [`${path}: ${JSON.stringify(before)} is now ${JSON.stringify(now)}`]
}

const same = (step: string, before: unknown, now: unknown): void => {
  const wrong = lost(before, now)
  if (wrong.length) throw new Error(`${step}:\n${wrong.slice(0, 20).join('\n')}`)
}

// ---------------------------------------------------------------------------

try {
  const tag = startingPoint()
  console.log(`${driver}: ${tag} -> this tree -> ${tag}`)
  const previous = checkOut(tag)
  mkdirSync(data)
  mkdirSync(backup)
  const database = await databases[driver]()

  const { seeded, before } = await serving(previous, database, async () => {
    const seeded = await seed()
    return { seeded, before: await look(seeded) }
  })
  if (!(before.all as { total: number }).total || !(before.found as string[] | undefined)?.length) throw new Error('The drill filled nothing in')
  await database.backup()

  await serving(root, database, async () => {
    same('After the upgrade', before, await look(seeded))
    const owner = await signIn('owner')
    await call(owner, 'POST', `/api/bases/${seeded.base}/rows`, { title: 'After the upgrade', values: { [seeded.number]: 1 } })
    await call(owner, 'PATCH', `/api/bases/${seeded.base}/rows/${seeded.rows[0]}`, { values: { [seeded.number]: 101 } })
    await call(owner, 'POST', '/api/pages', { path: 'later', title: 'Later', content: 'written after the upgrade', status: 'verified' })
  })
  await database.verify?.()
  console.log(`${driver}: upgraded`)

  await database.restore()
  await serving(previous, database, async () => {
    const after = await look(seeded)
    same('After the restore', before, after)
    // Also nothing more than before: what was written after the backup is gone.
    same('After the restore, the other way round', after, before)
    const owner = await signIn('owner')
    await call(owner, 'POST', `/api/bases/${seeded.base}/rows`, { title: 'Carrying on', values: {} })
  })
  console.log(`${driver}: restored, and ${tag} runs on it again`)
} finally {
  if (driver !== 'sqlite') Bun.spawnSync(['docker', 'rm', '-f', '-v', container])
  rmSync(work, { recursive: true, force: true })
}
