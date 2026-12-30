<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Api, type PageSummary, type SpaceView, type UserPreferenceKey, type UserPreferenceMap } from '@/lib/api'
import { paramToPath } from '@/router'
import { useAuth } from '@/stores/auth'
import { useSpaces } from '@/stores/spaces'
import { readMigratedStorage } from '@/lib/storage'
import { useCopyUrl } from '@/composables/useCopyUrl'
import { useMenuDismiss } from '@/composables/useMenuDismiss'
import { useI18n } from '@/lib/i18n'
import MovePageDialog from '@/components/MovePageDialog.vue'
import AppIcon from '@/components/AppIcon.vue'

interface TreeNode {
  key: string
  label: string
  path: string
  page?: PageSummary
  /** On the first level, for a space that somebody set up. */
  space?: SpaceView
  children: Map<string, TreeNode>
}

interface TreeRow {
  key: string
  label: string
  path: string
  icon: string
  depth: number
  isPage: boolean
  /** A restriction holds on the page of this row. */
  restricted: boolean
  /** Where the row leads, null for a plain folder. */
  to: string | null
  hasChildren: boolean
  collapsed: boolean
}

interface NavDisplaySettings {
  showStarred: boolean
  showRecent: boolean
  showPages: boolean
  compact: boolean
}

const props = defineProps<{
  pages: PageSummary[]
}>()

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const spaces = useSpaces()
const copyUrl = useCopyUrl()
const { t } = useI18n()

const COLLAPSED_STORAGE_KEY = 'kawaii-wiki.ts:collapsed-folders'
const STARRED_STORAGE_KEY = 'kawaii-wiki.ts:starred-pages'
const RECENT_STORAGE_KEY = 'kawaii-wiki.ts:recent-pages'
const ORDER_STORAGE_KEY = 'kawaii-wiki.ts:page-order'
const legacyStorageKey = (key: string): string => key.replace('kawaii-wiki.ts:', 'ts-wiki:')
const COLLAPSED_PREFERENCE_KEY: UserPreferenceKey = 'nav:collapsed'
const STARRED_PREFERENCE_KEY: UserPreferenceKey = 'nav:starred'
const ORDER_PREFERENCE_KEY: UserPreferenceKey = 'nav:page-order'
const NAV_LAYOUT_VERSION_KEY = 'kawaii-wiki.ts:nav-layout-version'
const NAV_DISPLAY_STORAGE_KEY = 'kawaii-wiki.ts:nav-display'
const DEFAULT_NAV_DISPLAY: NavDisplaySettings = {
  showStarred: true,
  showRecent: true,
  showPages: true,
  compact: false,
}
const needsNavLayoutMigration = typeof window !== 'undefined'
  && window.localStorage.getItem(NAV_LAYOUT_VERSION_KEY) !== '2'
const storedCollapsedFolders = typeof window === 'undefined'
  ? null
  : readMigratedStorage(COLLAPSED_STORAGE_KEY, [legacyStorageKey(COLLAPSED_STORAGE_KEY)])

const readStringList = (key: string): string[] => {
  if (typeof window === 'undefined') return []
  try {
    const value = JSON.parse(readMigratedStorage(key, [legacyStorageKey(key)]) ?? '[]')
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

const readOrder = (): Record<string, number> => {
  if (typeof window === 'undefined') return {}
  try {
    const value = JSON.parse(readMigratedStorage(ORDER_STORAGE_KEY, [legacyStorageKey(ORDER_STORAGE_KEY)]) ?? '{}')
    return coerceOrder(value) ?? {}
  } catch {
    return {}
  }
}

const readNavDisplay = (): NavDisplaySettings => {
  if (typeof window === 'undefined') return { ...DEFAULT_NAV_DISPLAY }
  try {
    const value = JSON.parse(window.localStorage.getItem(NAV_DISPLAY_STORAGE_KEY) ?? '{}') as Partial<NavDisplaySettings>
    return {
      showStarred: typeof value.showStarred === 'boolean' ? value.showStarred : true,
      showRecent: typeof value.showRecent === 'boolean' ? value.showRecent : true,
      showPages: typeof value.showPages === 'boolean' ? value.showPages : true,
      compact: typeof value.compact === 'boolean' ? value.compact : false,
    }
  } catch {
    return { ...DEFAULT_NAV_DISPLAY }
  }
}

const coerceOrder = (value: unknown): Record<string, number> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value as Record<string, unknown>)
  const out: Record<string, number> = {}
  for (const [path, order] of entries) {
    if (typeof order !== 'number' || !Number.isFinite(order)) return null
    out[path] = Math.trunc(order)
  }
  return out
}

const coerceStringList = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null

const hasPreference = (preferences: UserPreferenceMap, key: UserPreferenceKey): boolean =>
  Object.prototype.hasOwnProperty.call(preferences, key)

const collapsed = ref(readStringList(COLLAPSED_STORAGE_KEY))
const starred = ref(readStringList(STARRED_STORAGE_KEY))
const recent = ref(readStringList(RECENT_STORAGE_KEY))
const manualOrder = ref(readOrder())
const treeFilter = ref('')
const navDisplay = ref(readNavDisplay())
const draggingPath = ref<string | null>(null)
const movePath = ref<string | null>(null)
/** The folder that a page was dropped on. */
const moveFolder = ref<string | null>(null)
const treeRoot = ref<HTMLElement | null>(null)

const closeMenus = useMenuDismiss(treeRoot, 'details[data-menu]')

const persist = (key: string, value: unknown): void => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(key, JSON.stringify(value))
}

const updateNavDisplay = (key: keyof NavDisplaySettings, value: boolean): void => {
  navDisplay.value = { ...navDisplay.value, [key]: value }
  persist(NAV_DISPLAY_STORAGE_KEY, navDisplay.value)
}

const persistPreference = (key: UserPreferenceKey, value: unknown): void => {
  if (!auth.isAuthed) return
  void Api.updatePreferences({ [key]: value } as UserPreferenceMap).catch(() => {})
}

const loadServerPreferences = async (): Promise<boolean> => {
  if (!auth.isAuthed) return false
  try {
    const preferences = await Api.preferences()
    const hasCollapsedPreference = hasPreference(preferences, COLLAPSED_PREFERENCE_KEY)
    if (hasPreference(preferences, COLLAPSED_PREFERENCE_KEY)) {
      const value = coerceStringList(preferences[COLLAPSED_PREFERENCE_KEY])
      if (value) {
        collapsed.value = value
        persist(COLLAPSED_STORAGE_KEY, value)
      }
    }
    if (hasPreference(preferences, STARRED_PREFERENCE_KEY)) {
      const value = coerceStringList(preferences[STARRED_PREFERENCE_KEY])
      if (value) {
        starred.value = value
        persist(STARRED_STORAGE_KEY, value)
      }
    }
    if (hasPreference(preferences, ORDER_PREFERENCE_KEY)) {
      const value = coerceOrder(preferences[ORDER_PREFERENCE_KEY])
      if (value) {
        manualOrder.value = value
        persist(ORDER_STORAGE_KEY, value)
      }
    }
    return hasCollapsedPreference
  } catch {
    // Keep localStorage as the offline/source-of-last-resort state.
    return false
  }
}

const pageByPath = computed(() => new Map(props.pages.map((page) => [page.path, page])))
const starredPages = computed(() => starred.value.map((path) => pageByPath.value.get(path)).filter(Boolean) as PageSummary[])
const currentPath = computed(() => paramToPath(route.params.path))
const recentPages = computed(() => recent.value
  .map((path) => pageByPath.value.get(path))
  .filter((page): page is PageSummary => Boolean(page) && page?.path !== currentPath.value)
  .slice(0, 3))
const isCollapsed = (path: string): boolean => collapsed.value.includes(path)
const isStarred = (path: string): boolean => starred.value.includes(path)

const folderPaths = (): string[] => {
  const folders = new Set<string>()
  for (const page of props.pages) {
    const segments = page.path.split('/').filter(Boolean)
    for (let index = 1; index < segments.length; index += 1) {
      folders.add(segments.slice(0, index).join('/'))
    }
  }
  return [...folders]
}

const ancestorPaths = (path: string): Set<string> => {
  const segments = path.split('/').filter(Boolean)
  return new Set(segments.map((_, index) => segments.slice(0, index + 1).join('/')))
}

const initializeCollapsedFolders = (): void => {
  const open = ancestorPaths(currentPath.value)
  collapsed.value = folderPaths().filter((path) => !open.has(path))
  persist(COLLAPSED_STORAGE_KEY, collapsed.value)
}

watch(
  currentPath,
  (path) => {
    if (!path || !pageByPath.value.has(path)) return
    const open = ancestorPaths(path)
    const nextCollapsed = collapsed.value.filter((item) => !open.has(item))
    if (nextCollapsed.length !== collapsed.value.length) {
      collapsed.value = nextCollapsed
      persist(COLLAPSED_STORAGE_KEY, collapsed.value)
      persistPreference(COLLAPSED_PREFERENCE_KEY, collapsed.value)
    }
    recent.value = [path, ...recent.value.filter((item) => item !== path)].slice(0, 6)
    persist(RECENT_STORAGE_KEY, recent.value)
  },
  { immediate: true },
)

onMounted(() => {
  void loadServerPreferences().then((hasServerPreference) => {
    if (!hasServerPreference && (needsNavLayoutMigration || storedCollapsedFolders === null)) {
      initializeCollapsedFolders()
      window.localStorage.setItem(NAV_LAYOUT_VERSION_KEY, '2')
      persistPreference(COLLAPSED_PREFERENCE_KEY, collapsed.value)
    }
  })
})

watch(
  () => auth.isAuthed,
  (isAuthed) => {
    if (isAuthed) void loadServerPreferences()
  },
)

function toggleCollapse(path: string): void {
  collapsed.value = isCollapsed(path)
    ? collapsed.value.filter((item) => item !== path)
    : [...collapsed.value, path]
  persist(COLLAPSED_STORAGE_KEY, collapsed.value)
  persistPreference(COLLAPSED_PREFERENCE_KEY, collapsed.value)
}

function toggleStar(path: string): void {
  starred.value = isStarred(path)
    ? starred.value.filter((item) => item !== path)
    : [path, ...starred.value]
  persist(STARRED_STORAGE_KEY, starred.value)
  persistPreference(STARRED_PREFERENCE_KEY, starred.value)
}

function comparePages(a: PageSummary, b: PageSummary): number {
  const aManual = manualOrder.value[a.path]
  const bManual = manualOrder.value[b.path]
  if (aManual !== undefined || bManual !== undefined) {
    return (aManual ?? Number.MAX_SAFE_INTEGER) - (bManual ?? Number.MAX_SAFE_INTEGER) || a.path.localeCompare(b.path)
  }
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  const aOrder = a.navOrder ?? Number.MAX_SAFE_INTEGER
  const bOrder = b.navOrder ?? Number.MAX_SAFE_INTEGER
  return aOrder - bOrder || a.path.localeCompare(b.path)
}

function compareNodes(a: TreeNode, b: TreeNode): number {
  if (a.page && b.page) return comparePages(a.page, b.page)
  if (a.page && !b.page) {
    if (a.page.pinned) return -1
    if (a.page.navOrder !== null) return -1
  }
  if (!a.page && b.page) {
    if (b.page.pinned) return 1
    if (b.page.navOrder !== null) return 1
  }
  return a.label.localeCompare(b.label)
}

/** The administrators' order of the spaces, with one's own space first. */
const spacePosition = ({ space }: TreeNode): number =>
  space?.type === 'personal' ? 0 : space?.position || Number.MAX_SAFE_INTEGER

const compareSpaces = (a: TreeNode, b: TreeNode): number =>
  spacePosition(a) - spacePosition(b) || compareNodes(a, b)

function movePersonalOrder(path: string, delta: -1 | 1): void {
  const ordered = [...props.pages].sort(comparePages)
  const index = ordered.findIndex((page) => page.path === path)
  const next = index + delta
  if (index < 0 || next < 0 || next >= ordered.length) return
  const [page] = ordered.splice(index, 1)
  if (!page) return
  ordered.splice(next, 0, page)
  manualOrder.value = Object.fromEntries(ordered.map((item, order) => [item.path, order]))
  persist(ORDER_STORAGE_KEY, manualOrder.value)
  persistPreference(ORDER_PREFERENCE_KEY, manualOrder.value)
}

const copyLink = (path: string): Promise<void> => copyUrl(`${window.location.origin}/${path}`, t('linkCopied'))

function followMove({ from, to }: { from: string; to: string }): void {
  // Realtime may already have followed the redirect, which leaves a note in the query.
  if (currentPath.value === from || currentPath.value === to) void router.push('/' + to)
  else if (currentPath.value.startsWith(`${from}/`)) void router.push(`/${to}${currentPath.value.slice(from.length)}`)
}

const canMove = (row: TreeRow): boolean => row.isPage && spaces.canEditAt(row.path)

function openMove(path: string, folder: string | null = null): void {
  moveFolder.value = folder
  movePath.value = path
}

function onDragStart(row: TreeRow, event: DragEvent): void {
  if (!canMove(row)) return
  draggingPath.value = row.path
  event.dataTransfer?.setData('text/plain', row.path)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}

function onDrop(row: TreeRow, event: DragEvent): void {
  const source = draggingPath.value || event.dataTransfer?.getData('text/plain')
  draggingPath.value = null
  if (source && source !== row.path && spaces.canEditAt(row.path)) openMove(source, row.path)
}

const rows = computed<TreeRow[]>(() => {
  const root: TreeNode = { key: '', label: '', path: '', children: new Map() }

  for (const page of props.pages) {
    const segments = page.path.split('/').filter(Boolean)
    let current = root
    segments.forEach((segment, index) => {
      const path = segments.slice(0, index + 1).join('/')
      let child = current.children.get(segment)
      if (!child) {
        child = { key: path, label: segment, path, children: new Map() }
        current.children.set(segment, child)
      }
      if (index === segments.length - 1) {
        child.page = page
        child.label = page.title
      }
      current = child
    })
  }

  for (const space of spaces.list) {
    const isSetUp = space.createdAt !== null
    const node = root.children.get(space.key)
    if (node) node.space = space
    if (!isSetUp) continue
    if (node && space.name !== space.key) node.label = space.name
    if (!node) root.children.set(space.key, { key: space.key, label: space.name, path: space.key, space, children: new Map() })
  }

  const out: TreeRow[] = []
  const query = treeFilter.value.trim().toLocaleLowerCase()
  const matchingPaths = query
    ? new Set(props.pages
        .filter((page) => [page.title, page.path, page.description, ...page.labels, spaces.nameOf(page.spaceKey)]
          .some((value) => value.toLocaleLowerCase().includes(query)))
        .map((page) => page.path))
    : null
  const branchMatches = ({ path, space }: TreeNode): boolean =>
    !matchingPaths
    || Boolean(space?.name.toLocaleLowerCase().includes(query))
    || [...matchingPaths].some((match) => match === path || match.startsWith(`${path}/`))
  const visit = (node: TreeNode, depth: number): void => {
    const children = [...node.children.values()].sort(node === root ? compareSpaces : compareNodes)
    for (const child of children) {
      if (!branchMatches(child)) continue
      const isSpace = Boolean(child.space && child.space.createdAt !== null)
      out.push({
        key: child.key,
        label: child.label,
        path: child.path,
        icon: (isSpace && child.space?.icon) || child.page?.icon || '',
        depth,
        isPage: Boolean(child.page),
        restricted: Boolean(child.page?.restricted),
        to: child.page ? `/${child.path}` : isSpace ? `/_spaces/${child.key}` : null,
        hasChildren: child.children.size > 0,
        collapsed: matchingPaths ? false : isCollapsed(child.path),
      })
      if (matchingPaths || !isCollapsed(child.path)) visit(child, depth + 1)
    }
  }
  visit(root, 0)
  return out
})
</script>

<template>
  <nav ref="treeRoot" class="flex flex-col gap-3" :class="{ 'page-tree-compact': navDisplay.compact }">
    <div class="flex items-center gap-1.5">
      <label class="relative min-w-0 flex-1">
        <span class="sr-only">{{ t('filterPages') }}</span>
        <input
          v-model="treeFilter"
          class="input h-9 w-full py-1 pl-9 pr-8 text-sm"
          type="search"
          :placeholder="t('filterPages')"
        />
        <AppIcon class="pointer-events-none absolute left-3 top-2.5 text-[var(--c-text-muted)]" name="search" :size="15" />
        <button
          v-if="treeFilter"
          class="absolute right-1 top-1 inline-flex h-7 w-7 items-center justify-center rounded text-[var(--c-text-muted)] hover:bg-[var(--c-surface-muted)]"
          type="button"
          :aria-label="t('clearSearch')"
          @click="treeFilter = ''"
        >
          ×
        </button>
      </label>
      <details class="relative shrink-0" data-menu>
        <summary
          class="icon-control inline-flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text-muted)] hover:bg-[var(--c-surface-muted)] hover:text-[var(--c-text)]"
          :aria-label="t('sidebarDisplay')"
          :data-tooltip="t('sidebarDisplay')"
          data-tooltip-align="end"
        >
          <AppIcon name="sliders" :size="16" />
        </summary>
        <div class="absolute right-0 z-50 mt-2 w-56 rounded-lg border border-[var(--c-border)] bg-[var(--c-surface)] p-3 shadow-lg">
          <p class="mb-2 text-sm font-semibold">{{ t('sidebarDisplay') }}</p>
          <label class="flex cursor-pointer items-center gap-2 py-1.5 text-sm">
            <input :checked="navDisplay.showStarred" type="checkbox" @change="updateNavDisplay('showStarred', ($event.target as HTMLInputElement).checked)" />
            <AppIcon name="star" :size="15" />{{ t('showStarred') }}
          </label>
          <label class="flex cursor-pointer items-center gap-2 py-1.5 text-sm">
            <input :checked="navDisplay.showRecent" type="checkbox" @change="updateNavDisplay('showRecent', ($event.target as HTMLInputElement).checked)" />
            <AppIcon name="history" :size="15" />{{ t('showRecent') }}
          </label>
          <label class="flex cursor-pointer items-center gap-2 py-1.5 text-sm">
            <input :checked="navDisplay.showPages" type="checkbox" @change="updateNavDisplay('showPages', ($event.target as HTMLInputElement).checked)" />
            <AppIcon name="book" :size="15" />{{ t('showPageList') }}
          </label>
          <div class="my-2 border-t border-[var(--c-border)]"></div>
          <label class="flex cursor-pointer items-center justify-between gap-2 py-1.5 text-sm">
            <span>{{ t('compactSidebar') }}</span>
            <input :checked="navDisplay.compact" type="checkbox" @change="updateNavDisplay('compact', ($event.target as HTMLInputElement).checked)" />
          </label>
        </div>
      </details>
    </div>

    <section v-if="navDisplay.showStarred && starredPages.length" class="space-y-1">
      <div class="flex items-center gap-1.5 px-2 text-xs font-semibold text-[var(--c-text-muted)]">
        <AppIcon name="star" :size="13" />{{ t('starred') }}
      </div>
      <RouterLink
        v-for="page in starredPages"
        :key="'starred:' + page.path"
        :to="'/' + page.path"
        class="page-tree-row"
        active-class="page-tree-row-active"
      >
        <span v-if="page.icon" aria-hidden="true">{{ page.icon }}</span>
        <AppIcon v-else name="book" :size="15" />
        <span class="truncate">{{ page.title }}</span>
      </RouterLink>
    </section>

    <details v-if="navDisplay.showRecent && recentPages.length" class="group/recent">
      <summary class="flex cursor-pointer list-none items-center gap-1.5 rounded px-2 py-1 text-xs font-semibold text-[var(--c-text-muted)] hover:bg-[var(--c-surface-muted)]">
        <AppIcon name="history" :size="13" />
        <span class="flex-1">{{ t('recent') }}</span>
        <AppIcon class="group-open/recent:hidden" name="chevron-right" :size="13" />
        <AppIcon class="hidden group-open/recent:block" name="chevron-down" :size="13" />
      </summary>
      <div class="mt-1 space-y-1">
        <RouterLink
          v-for="page in recentPages"
          :key="'recent:' + page.path"
          :to="'/' + page.path"
          class="page-tree-row"
          active-class="page-tree-row-active"
        >
          <span v-if="page.icon" aria-hidden="true">{{ page.icon }}</span>
          <AppIcon v-else name="book" :size="15" />
          <span class="truncate">{{ page.title }}</span>
        </RouterLink>
      </div>
    </details>

    <section v-if="navDisplay.showPages" class="flex flex-col gap-0.5">
    <template v-for="row in rows" :key="row.key">
      <div
        class="page-tree-line group"
        :class="draggingPath && draggingPath !== row.path ? 'outline outline-1 outline-[var(--c-accent-text)]/40' : ''"
        :style="{ paddingLeft: 0.25 + row.depth * 0.75 + 'rem' }"
        :draggable="canMove(row)"
        @dragstart="onDragStart(row, $event)"
        @dragend="draggingPath = null"
        @dragover.prevent
        @drop.prevent="onDrop(row, $event)"
      >
        <button
          v-if="row.hasChildren"
          class="page-tree-icon"
          type="button"
          :title="row.collapsed ? t('expandFolder') : t('collapseFolder')"
          :aria-label="t(row.collapsed ? 'expandNamedFolder' : 'collapseNamedFolder', { name: row.label })"
          :aria-expanded="!row.collapsed"
          @click="toggleCollapse(row.path)"
        >
          <AppIcon :name="row.collapsed ? 'chevron-right' : 'chevron-down'" :size="14" />
        </button>
        <span v-else class="page-tree-spacer"></span>
        <RouterLink
          v-if="row.to"
          :to="row.to"
          class="page-tree-row"
          :class="{ 'font-semibold': !row.isPage }"
          active-class="page-tree-row-active"
        >
          <span v-if="row.icon" class="shrink-0" aria-hidden="true">{{ row.icon }}</span>
          <AppIcon v-else :name="row.isPage ? 'book' : 'folder'" :size="15" class="shrink-0 text-[var(--c-text-muted)]" />
          <span class="truncate">{{ row.label }}</span>
          <span v-if="row.restricted" class="shrink-0 text-[var(--c-text-muted)]" :title="t('restrictedPage')">
            <AppIcon name="lock" :size="13" />
            <span class="sr-only">{{ t('restrictedPage') }}</span>
          </span>
        </RouterLink>
        <span v-else class="page-tree-folder flex items-center gap-1.5">
          <AppIcon :name="row.collapsed ? 'folder' : 'folder-open'" :size="16" class="shrink-0" />
          <span class="truncate">{{ row.label }}</span>
        </span>
        <div v-if="row.to" class="page-tree-actions">
          <RouterLink
            v-if="spaces.canEditAt(row.path)"
            class="page-tree-icon"
            :to="{ name: 'new', query: { path: `${row.path}/new-page` } }"
            :title="t('newChild')"
            :aria-label="t('newChildOf', { name: row.label })"
          >
            <AppIcon name="plus" :size="15" />
          </RouterLink>
          <details v-if="row.isPage" data-menu>
          <summary class="page-tree-icon cursor-pointer list-none" :title="t('moreActions')" :aria-label="t('moreActionsFor', { name: row.label })" @click.stop>
            <AppIcon name="more" :size="15" />
          </summary>
          <div class="page-tree-actions-menu" @click="closeMenus()">
            <button type="button" @click="copyLink(row.path)">
              <AppIcon name="link" :size="14" />{{ t('copyLink') }}
            </button>
            <button type="button" @click="toggleStar(row.path)">
              <AppIcon name="star" :size="14" />{{ isStarred(row.path) ? t('unstar') : t('starPage') }}
            </button>
            <button type="button" @click="movePersonalOrder(row.path, -1)">
              <AppIcon name="chevron-up" :size="14" />{{ t('moveUpMyList') }}
            </button>
            <button type="button" @click="movePersonalOrder(row.path, 1)">
              <AppIcon name="chevron-down" :size="14" />{{ t('moveDownMyList') }}
            </button>
            <button v-if="canMove(row)" type="button" @click="openMove(row.path)">
              <AppIcon name="folder" :size="14" />{{ t('move') }}
            </button>
          </div>
        </details>
        </div>
      </div>
    </template>
      <p v-if="treeFilter && !rows.length" class="px-2 py-3 text-sm text-[var(--c-text-muted)]">
        {{ t('noMatchingPages') }}
      </p>
    </section>

    <MovePageDialog :path="movePath" :folder="moveFolder" @close="movePath = null" @moved="followMove" />
  </nav>
</template>
