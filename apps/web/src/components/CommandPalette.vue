<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { normalizePath } from '@kawaii-wiki/core'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import { useListNavigation, useSearch } from '@/composables/useSearch'
import { useAiStatus } from '@/composables/useAiStatus'
import { useAuth } from '@/stores/auth'
import { Api } from '@/lib/api'
import ModalDialog from '@/components/ModalDialog.vue'
import { useI18n } from '@/lib/i18n'

interface CommandItem {
  readonly key: string
  readonly icon?: string
  readonly label: string
  readonly detail: string
  readonly run: () => void
}

const router = useRouter()
const pages = usePages()
const spaces = useSpaces()
const auth = useAuth()
const ai = useAiStatus(() => auth.user?.id)
const open = ref(false)
const input = ref<HTMLInputElement | null>(null)
const search = useSearch({ limit: 8, debounceMs: 120, scope: 'title' })
const dailyNotesPath = ref('journal')
const dailyNotesTimeZone = ref(browserTimeZone())
const commandSettingsLoaded = ref(false)
const { t } = useI18n()

const localPages = computed(() => {
  const needle = search.q.value.trim().toLowerCase()
  if (!needle) return pages.list.slice(0, 8)
  return pages.list
    .filter((page) => `${page.title} ${page.path}`.toLowerCase().includes(needle))
    .slice(0, 8)
})
const pageByPath = computed(() => new Map(pages.list.map((page) => [page.path, page])))
const todayIso = computed(() => isoDateInTimeZone(dailyNotesTimeZone.value))
const todayNotePath = computed(() => normalizePath(`${dailyNotesPath.value}/${todayIso.value}`) || `journal/${todayIso.value}`)
const todayNoteTitle = computed(() => t('dailyNote', { date: todayIso.value }))

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function isoDateInTimeZone(timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const value = (type: string): string => parts.find((part) => part.type === type)?.value ?? '01'
  return `${value('year')}-${value('month')}-${value('day')}`
}

async function loadCommandSettings(): Promise<void> {
  if (commandSettingsLoaded.value) return
  try {
    const settings = await Api.publicSettings()
    dailyNotesPath.value = normalizePath(settings.dailyNotesPath) || 'journal'
    dailyNotesTimeZone.value = settings.timezone || browserTimeZone()
  } catch {
    dailyNotesPath.value = 'journal'
    dailyNotesTimeZone.value = browserTimeZone()
  } finally {
    commandSettingsLoaded.value = true
  }
}

const items = computed<CommandItem[]>(() => {
  const out: CommandItem[] = []
  const seen = new Set<string>()
  const pushPage = (path: string, title: string, detail: string, icon = ''): void => {
    if (seen.has(path)) return
    seen.add(path)
    out.push({
      key: `page:${path}`,
      icon,
      label: title,
      detail,
      run: () => router.push('/' + path),
    })
  }

  for (const hit of search.hits.value) pushPage(hit.path, hit.title, `/${hit.path}`, pageByPath.value.get(hit.path)?.icon ?? '')
  for (const page of localPages.value) pushPage(page.path, page.title, `/${page.path}`, page.icon)

  // Titles are all that is looked at here. The words of pages and of the values of rows are searched on
  // the search screen: below the best title, and first when no title matches.
  const text = search.q.value.trim()
  if (text) {
    out.splice(Math.min(out.length, 1), 0, {
      key: 'search-text',
      label: t('searchAllText', { query: text }),
      detail: t('searchAllTextDetail'),
      run: () => router.push({ name: 'search', query: { q: text } }),
    })
  }

  // Whatever was typed can be asked as it is. With nothing typed it comes high up, where it is seen,
  // and not first, so that Enter still opens a page.
  const typed = search.q.value.trim()
  if (ai.value?.available) {
    out.splice(typed ? out.length : 1, 0, {
      key: 'ask',
      label: typed ? t('aiAskQuery', { query: typed }) : t('aiAskWiki'),
      detail: t('aiOpensAsk'),
      run: () => router.push({ path: '/_ask', ...(typed ? { query: { q: typed } } : {}) }),
    })
  }

  const normalized = normalizePath(search.q.value)
  if (normalized && spaces.canEditAt(normalized) && !pages.list.some((page) => page.path === normalized)) {
    out.push({
      key: `create:${normalized}`,
      label: t('createNamedPage', { path: normalized }),
      detail: t('newPage'),
      run: () => router.push({ name: 'new', query: { path: normalized } }),
    })
  }

  // Commands follow the same query as the pages, so a search does not end in unrelated entries.
  const needle = search.q.value.trim().toLowerCase()
  const pushCommand = (item: CommandItem): void => {
    if (!needle || `${item.label} ${item.detail}`.toLowerCase().includes(needle)) out.push(item)
  }

  const todayPage = pageByPath.value.get(todayNotePath.value)
  if (todayPage || spaces.canEditAt(todayNotePath.value)) {
    pushCommand({
      key: 'today-note',
      icon: todayPage?.icon || '🗓️',
      label: t('todayNote'),
      detail: todayPage ? `/${todayPage.path}` : t('createAtPath', { path: `/${todayNotePath.value}` }),
      run: () => {
        if (todayPage) router.push('/' + todayPage.path)
        else router.push({
          name: 'new',
          query: {
            path: todayNotePath.value,
            template: 'builtin:journal',
            title: todayNoteTitle.value,
          },
        })
      },
    })
  }

  for (const space of spaces.list) {
    if (space.createdAt === null) continue
    pushCommand({
      key: `space:${space.key}`,
      icon: space.icon,
      label: space.name,
      detail: t('space'),
      run: () => router.push(`/_spaces/${space.key}`),
    })
  }
  pushCommand({
    key: 'spaces',
    label: t('spaces'),
    detail: t('spacesHint'),
    run: () => router.push('/_spaces'),
  })
  pushCommand({
    key: 'events',
    label: t('events'),
    detail: t('calendarIndex'),
    run: () => router.push('/_events'),
  })
  pushCommand({
    key: 'graph',
    label: t('graph'),
    detail: t('graphView'),
    run: () => router.push('/_graph'),
  })
  pushCommand({
    key: 'tags',
    label: t('tags'),
    detail: t('browseByLabel'),
    run: () => router.push('/_tags'),
  })
  pushCommand({
    key: 'changes',
    label: t('changes'),
    detail: t('activityFeed'),
    run: () => router.push('/_changes'),
  })
  pushCommand({
    key: 'shortcuts',
    label: t('keyboardShortcuts'),
    detail: t('showHelp'),
    run: () => window.dispatchEvent(new Event('open-shortcuts-help')),
  })
  pushCommand({
    key: 'links',
    label: t('brokenLinks'),
    detail: t('findMissingPages'),
    run: () => router.push('/_links'),
  })
  if (spaces.canEditSomewhere) {
    pushCommand({
      key: 'new',
      label: t('newPage'),
      detail: t('blankDraft'),
      run: () => router.push('/_new'),
    })
  }
  return out
})

async function openPalette(): Promise<void> {
  open.value = true
  navigation.reset()
  await Promise.all([
    pages.list.length ? Promise.resolve() : pages.refresh(),
    loadCommandSettings(),
  ])
  await nextTick()
  input.value?.focus()
  input.value?.select()
}

function close(): void {
  open.value = false
  search.q.value = ''
  search.clear()
}

function runSelected(): void {
  const item = items.value[navigation.selected.value]
  if (!item) return
  item.run()
  close()
}

function onKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    void openPalette()
    return
  }
  if (!open.value || event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  } else {
    navigation.onKeydown(event)
  }
}

const navigation = useListNavigation(computed(() => items.value.length), runSelected)

watch(() => search.q.value, (value) => {
  navigation.reset()
  const query = value.trim()
  if (!query) {
    search.clear()
    return
  }
  search.schedule()
})

function chooseRecent(query: string): void {
  search.q.value = query
  search.schedule()
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('open-command-palette', openPalette)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('open-command-palette', openPalette)
})
</script>

<template>
  <ModalDialog
    :open="open"
    :title="t('commandPalette')"
    container-class="items-start justify-center p-4 pt-[12vh]"
    panel-class="card w-full max-w-2xl overflow-hidden p-0"
    @close="close"
  >
    <input
      ref="input"
      v-model="search.q.value"
      class="w-full border-0 border-b border-[var(--c-border)] bg-transparent px-4 py-3 text-lg outline-none"
      :placeholder="t('searchOrJump')"
      :aria-label="t('searchOrJump')"
      role="combobox"
      aria-controls="command-palette-results"
      :aria-expanded="Boolean(items.length)"
      :aria-activedescendant="navigation.activeId('command-palette-item')"
    />
    <div v-if="!search.q.value.trim() && search.recentSearches.value.length" class="border-b border-[var(--c-border)] px-4 py-3">
      <div class="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--c-text-muted)]">{{ t('recent') }}</div>
      <div class="flex flex-wrap gap-2">
        <button
          v-for="recent in search.recentSearches.value"
          :key="recent"
          class="accent-border-hover rounded-full border border-[var(--c-border)] px-3 py-1 text-sm"
          type="button"
          @click="chooseRecent(recent)"
        >
          {{ recent }}
        </button>
      </div>
    </div>
    <div id="command-palette-results" class="max-h-[24rem] overflow-auto p-2" role="listbox">
      <button
        v-for="(item, index) in items"
        :id="`command-palette-item-${index}`"
        :key="item.key"
        class="w-full rounded-md px-3 py-2 text-left flex items-center justify-between gap-4"
        :class="index === navigation.selected.value ? 'bg-[var(--c-surface-muted)]' : 'hover:bg-[var(--c-surface-muted)]'"
        type="button"
        role="option"
        :aria-selected="index === navigation.selected.value"
        @mouseenter="navigation.selected.value = index"
        @click="item.run(); close()"
      >
        <span v-if="item.icon" class="shrink-0 text-lg" aria-hidden="true">{{ item.icon }}</span>
        <span class="min-w-0 flex-1">
          <span class="block font-medium truncate">{{ item.label }}</span>
          <span class="block text-xs text-[var(--c-text-muted)] truncate">{{ item.detail }}</span>
        </span>
        <span v-if="index === navigation.selected.value" class="text-xs text-[var(--c-text-muted)]">{{ t('enter') }}</span>
      </button>
    </div>
  </ModalDialog>
</template>
