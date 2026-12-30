import { contentWithTocFrontmatter, parseMarkdownFrontmatter, serializePageFile, type PageFileData, type Principal } from '@kawaii-wiki/core'
import type { Services } from '../services/index.ts'
import type { UpsertPageFileOptions } from '../services/pages.ts'
import type { EventBus } from '../realtime/bus.ts'
import type { GitEnv } from '../env.ts'
import { pageFileData, type GitStorage, type GitSyncHandlers } from './git.ts'
import type { Page } from '../db/schema.ts'
import { unrefTimer } from '../utils/timers.ts'

export interface GitSyncPageWrite {
  readonly action: 'created' | 'updated' | 'deleted'
  readonly page?: Page
  readonly path: string
  readonly principal: Principal
}

export interface GitSyncRuntimeDeps {
  readonly services: Services
  readonly bus: EventBus
  readonly systemPrincipal?: Principal
  readonly onPageWrite?: (write: GitSyncPageWrite) => void
  readonly authoritative?: boolean
}

/** Whether an import would leave the page as it is. A write would add a revision and notify everyone. */
const isSamePage = (page: Page, file: PageFileData, options: UpsertPageFileOptions): boolean =>
  serializePageFile(pageFileData(page)) === serializePageFile({
    title: file.title.trim() || page.title,
    description: file.description || page.description,
    icon: file.icon ?? page.icon,
    coverUrl: file.coverUrl ?? page.coverUrl,
    coverPosition: file.coverPosition ?? page.coverPosition,
    content: contentWithTocFrontmatter(file),
    status: options.status ?? page.status,
    publishAt: options.publishAt === undefined ? page.publishAt : options.publishAt,
  })

export const createGitSyncHandlers = ({
  services,
  bus,
  systemPrincipal: suppliedPrincipal,
  onPageWrite,
  authoritative = false,
}: GitSyncRuntimeDeps): GitSyncHandlers => {
  /** Paths that a renamed file is about to come to. */
  const arriving = new Set<string>()
  /** What an archived or deleted space holds stays as it is, whatever the repository says. */
  const system = async (): Promise<Principal> => suppliedPrincipal ?? await services.authz.systemPrincipal('git-sync')

  return {
    upsert: async (path, source, changed) => {
      const systemPrincipal = await system()
      // A previous authoritative reconciliation may have archived this path while
      // the remote was empty or incomplete. Bring it back before applying Git so
      // imports cannot silently conflict with the trash entry forever.
      const isBack = authoritative && (await services.pages.trash()).some((page) => page.path === path)
      if (isBack) await services.pages.restore(path, systemPrincipal)
      // A file without a status is a published page. One that nobody has touched since the
      // last sync may predate the status key, so it must not publish a draft on a restart.
      const stored = await services.pages.getByPath(path)
      const publishing = authoritative && (changed || !stored.ok)
      // Releases up to 1.0.37-alpha.1 wrote `toc: true` into every file, whatever the page said.
      const file = stored.ok && !changed && source.toc
        ? { ...source, toc: parseMarkdownFrontmatter(stored.value.content).toc }
        : source
      const options = {
        status: file.status ?? (publishing ? 'verified' as const : undefined),
        publishAt: file.publishAt ?? (publishing ? null : undefined),
      }
      if (stored.ok && isSamePage(stored.value, file, options)) return
      // A file that comes back with another text may be about something else, which nobody has shared.
      if (isBack) await services.shares.endLinksTo(path)
      const result = await services.pages.upsertFromFile(path, file, options, systemPrincipal)
      // A link with subpages was not made for a page that has come here from somewhere else.
      if (result.ok && arriving.delete(result.value.page.path)) await services.shares.leaveOut(result.value.page.path)
      if (result.ok) {
        const action = result.value.created ? 'created' : 'updated'
        if (onPageWrite) onPageWrite({ action, page: result.value.page, path: result.value.page.path, principal: systemPrincipal })
        else bus.emit({ type: 'page:changed', action, path: result.value.page.path })
      }
    },
    remove: async (path, isRenamed = false, renamedTo) => {
      const systemPrincipal = await system()
      // Who could not read the page under its old name must not read it under the new one. This
      // comes before the page does, so that it is never open there.
      if (renamedTo) {
        arriving.add(renamedTo)
        await services.restrictions.keep(path, renamedTo)
      }
      if ((await services.pages.remove(path, systemPrincipal)).ok) {
        if (isRenamed) await services.shares.endLinksTo(path)
        if (onPageWrite) onPageWrite({ action: 'deleted', path, principal: systemPrincipal })
        else bus.emit({ type: 'page:changed', action: 'deleted', path })
      }
    },
    reconcile: authoritative
      ? async (trackedPaths) => {
          const systemPrincipal = await system()
          const tracked = new Set(trackedPaths)
          for (const page of await services.pages.allActive()) {
            if (!tracked.has(page.path)) {
              const result = await services.pages.remove(page.path, systemPrincipal)
              if (result.ok) {
                if (onPageWrite) onPageWrite({ action: 'deleted', path: page.path, principal: systemPrincipal })
                else bus.emit({ type: 'page:changed', action: 'deleted', path: page.path })
              }
            }
          }
        }
      : undefined,
  }
}

export const startGitSyncScheduler = (
  git: GitStorage,
  gitEnv: GitEnv,
  handlers: GitSyncHandlers,
  onError: (error: unknown) => void = (error) => console.warn('[git] auto-sync failed', error),
): (() => void) => {
  if (!git.enabled || !gitEnv.remote || gitEnv.syncIntervalMs <= 0) return () => {}

  const timer = setInterval(() => {
    void git.sync(handlers).catch(onError)
  }, gitEnv.syncIntervalMs)
  unrefTimer(timer)
  console.log(`[git] auto-sync every ${gitEnv.syncIntervalMs}ms -> ${gitEnv.remote}`)

  return () => clearInterval(timer)
}
