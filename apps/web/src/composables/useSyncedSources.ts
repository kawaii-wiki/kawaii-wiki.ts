/**
 * Marks the blocks that a page offers to other places, for those who can edit
 * them: what is changed there changes elsewhere too. Each has a button that
 * copies its reference, and says where it is shown.
 */
import { watch, type Ref } from 'vue'
import { syncedReferenceMarkdown } from '@kawaii-wiki/core'
import { useToast } from './useToast'
import { Api, type PageSyncedBlocks } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

/** A list with more places than this can be narrowed by typing. */
const FILTERED_ABOVE = 10

export interface SyncedSourcePage {
  readonly id: string
  readonly path: string
}

export const useSyncedSources = (content: Ref<HTMLElement | null>, page: () => SyncedSourcePage | null, html: () => string) => {
  const { t, locale } = useI18n()
  const toast = useToast()

  const copy = async (markdown: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(markdown)
      toast.success(t('syncedCopied'))
    } catch {
      toast.error(t('syncedCopyFailed'))
    }
  }

  const shownOn = (places: PageSyncedBlocks['blocks'][number]['shownOn']): Node => {
    if (!places.length) return document.createTextNode(t('syncedNotShown'))
    const details = document.createElement('details')
    const summary = document.createElement('summary')
    summary.textContent = t('syncedShownOn', { count: places.length })
    const list = document.createElement('ul')
    // Page 2 before page 10, as a person would order them.
    const order = new Intl.Collator(locale.value, { numeric: true })
    const items = [...places].sort((a, b) => order.compare(a.title, b.title) || order.compare(a.path, b.path)).map((place) => {
      const item = document.createElement('li')
      const link = document.createElement('a')
      link.href = `/${place.path.split('/').map(encodeURIComponent).join('/')}`
      link.textContent = place.title
      // Where it is, since pages can have the same title.
      const at = document.createElement('span')
      at.className = 'kw-synced-place'
      at.textContent = `/${place.path}`
      item.append(link, ' ', at)
      list.append(item)
      return { item, words: `${place.title} /${place.path}`.toLocaleLowerCase(locale.value) }
    })
    // Pages that this person cannot open are not among them, which is said where the names are.
    const counted = document.createElement('p')
    counted.textContent = t('syncedCountNote')
    details.append(summary, counted)
    if (items.length > FILTERED_ABOVE) {
      const filter = document.createElement('input')
      filter.type = 'search'
      filter.className = 'input'
      filter.placeholder = t('syncedShownFilter')
      filter.setAttribute('aria-label', t('syncedShownFilter'))
      const none = document.createElement('p')
      none.textContent = t('syncedShownNoMatch')
      none.setAttribute('role', 'status')
      none.hidden = true
      filter.addEventListener('input', () => {
        const wanted = filter.value.trim().toLocaleLowerCase(locale.value)
        for (const { item, words } of items) item.hidden = !words.includes(wanted)
        none.hidden = items.some(({ item }) => !item.hidden)
      })
      details.append(filter, none)
    }
    details.append(list)
    return details
  }

  /** Counts the runs, so that an answer for text that is gone is dropped. */
  let run = 0
  const mark = async (): Promise<void> => {
    const current = run += 1
    const root = content.value
    const source = page()
    for (const bar of root?.querySelectorAll('.kw-synced-bar') ?? []) {
      bar.parentElement?.classList.remove('kw-synced-marked')
      bar.remove()
    }
    if (!root || !source) return
    const regions = [...root.querySelectorAll<HTMLElement>('.kw-synced-source[data-kw-synced-id]')]
    if (!regions.length) return
    const bars = new Map(regions.map((region) => {
      const id = region.dataset.kwSyncedId!
      const bar = document.createElement('div')
      // Words of the interface, which are not part of the text that comments are about.
      bar.className = 'kw-synced-bar wiki-media-note'
      const label = document.createElement('span')
      label.textContent = t('syncedSourceLabel')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'btn-ghost border border-[var(--c-border)]'
      button.textContent = t('syncedCopyReference')
      button.addEventListener('click', () => void copy(syncedReferenceMarkdown({ page: source.id, block: id })))
      bar.append(label, button)
      region.classList.add('kw-synced-marked')
      region.prepend(bar)
      return [id, bar]
    }))
    const offered = await Api.syncedBlocks.ofPage(source.path).catch(() => null)
    if (current !== run || offered?.page !== source.id) return
    for (const block of offered.blocks) {
      const bar = bars.get(block.id)
      bar?.append(shownOn(block.shownOn))
      if (!offered.limited) continue
      const limit = document.createElement('p')
      limit.className = 'kw-synced-limited'
      limit.textContent = t(offered.limited === 'unpublished' ? 'syncedSourceOnlyEditors' : 'syncedSourceOnlyAllowed')
      bar?.append(limit)
    }
  }

  watch([content, html, () => page()?.id, locale], () => void mark(), { flush: 'post' })
}
