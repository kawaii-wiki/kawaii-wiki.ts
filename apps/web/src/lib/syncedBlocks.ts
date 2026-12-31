/**
 * Puts synced blocks into their places in a text. A rendered page only says which
 * block stands where; what it says is asked for here, with the rights of whoever
 * is reading, and asked again when something may have changed it.
 */
import {
  MAX_SYNCED_EXPANSIONS,
  MAX_SYNCED_OUTPUT,
  MAX_SYNCED_REFERENCES,
  SYNCED_STATE_NOTES,
  isolateSyncedHtml,
  syncedRefKey,
  type SyncedRef,
} from '@kawaii-wiki/core'
import { Api, getToken, onTokenChange, type SyncedBlockAnswer } from './api'
import { localizeBlocks } from './blockText'
import { onAccessChange, onWikiEvent } from './realtime'

/** Places for a block, and those that were answered here and can be answered again. */
const PLACES = '.kw-synced[data-kw-synced-page]'
const ANSWERED = '.kw-synced[data-kw-synced-asked]'
/** An answer is used again for this long, so that typing beside a block does not ask for it at every key. */
const KEPT_MS = 30_000
/** Changes come in groups, as when a tree is moved. They are asked about once. */
const SETTLE_MS = 500

/** The fixed words are written in English and translated like those of rendered pages, also after a change of language. */
const LOADING = 'Loading...'
const FAILED = 'The synced block could not be loaded.'
/** Said on a block that not everybody who reads this page can see. */
const LIMITED = {
  unpublished: 'Its source is a draft or not published yet, so only people who can edit it see this.',
  restricted: 'Its source is restricted, so only people who can open it see this.',
}
/** What can be done about a block that cannot be shown. It is the same whatever the reason is. */
const NEXT_STEP = {
  reader: 'If you need what belongs here, ask someone who edits this page.',
  canEdit: 'To remove it, edit this page. For what belongs here, ask whoever placed it.',
  editor: 'Click it to delete it, or ask whoever placed it here what belongs here.',
}

/** Said on a place when it has drawn a block, whose headings are part of what is read. */
export const SYNCED_DRAWN = 'synced-drawn'

/** Fills in what is inside an answer: code, tabs, cards. */
type Enhance = (content: HTMLElement) => void

interface Waiting {
  readonly ref: SyncedRef
  readonly answer: (answer: SyncedBlockAnswer) => void
  readonly fail: (error: unknown) => void
}

const kept = new Map<string, { readonly at: number; readonly answer: Promise<SyncedBlockAnswer> }>()
/** What each place shows, so that one that did not change is not drawn again, with its open tab or running video. */
const drawn = new WeakMap<HTMLElement, string>()
const enhancers = new WeakMap<HTMLElement, Enhance>()
/** The text that each place stands in, and what each text holds of other pages. */
const texts = new WeakMap<HTMLElement, HTMLElement>()
const held = new WeakMap<HTMLElement, Map<HTMLElement, number>>()
let waiting: Waiting[] = []
let instances = 0
let listening = false

const send = async (): Promise<void> => {
  const batch = waiting
  waiting = []
  for (let from = 0; from < batch.length; from += MAX_SYNCED_REFERENCES) {
    const part = batch.slice(from, from + MAX_SYNCED_REFERENCES)
    try {
      const answers = new Map((await Api.syncedBlocks.resolve(part.map(({ ref }) => ref))).map((answer) => [syncedRefKey(answer), answer]))
      for (const { ref, answer, fail } of part) {
        const found = answers.get(syncedRefKey(ref))
        if (found) answer(found)
        else fail(new Error('No answer'))
      }
    } catch (error) {
      for (const { fail } of part) fail(error)
    }
  }
}

/** Ask once for all the places that appear together. */
const ask = (ref: SyncedRef): Promise<SyncedBlockAnswer> => {
  const key = `${getToken() ?? ''} ${syncedRefKey(ref)}`
  const known = kept.get(key)
  if (known && Date.now() - known.at < KEPT_MS) return known.answer
  const answer = new Promise<SyncedBlockAnswer>((resolve, reject) => {
    if (!waiting.length) queueMicrotask(() => void send())
    waiting.push({ ref, answer: resolve, fail: reject })
  })
  kept.set(key, { at: Date.now(), answer })
  answer.catch(() => kept.delete(key))
  return answer
}

const element = <Name extends keyof HTMLElementTagNameMap>(name: Name, className: string, text = ''): HTMLElementTagNameMap[Name] => {
  const created = document.createElement(name)
  created.className = className
  created.textContent = text
  return created
}

const showNote = (place: HTMLElement, text: string): void => {
  place.replaceChildren(element('p', 'wiki-media-note', text))
  localizeBlocks(place)
}

const linkTo = (href: string, text: string, className = ''): HTMLAnchorElement => {
  const link = element('a', className, text)
  link.href = href
  return link
}

const pathHref = (path: string): string => path.split('/').map(encodeURIComponent).join('/')

/**
 * One text can show one block in any number of places, so what it shows of other
 * pages is bounded on the screen as in a file that is given away.
 */
const takeRoom = (place: HTMLElement, size: number): boolean => {
  const text = texts.get(place)
  if (!text) return true
  const shown = held.get(text) ?? new Map<HTMLElement, number>()
  held.set(text, shown)
  shown.delete(place)
  if (!size) return true
  let used = 0
  for (const [other, taken] of shown) {
    if (text.contains(other)) used += taken
    else shown.delete(other)
  }
  if (shown.size >= MAX_SYNCED_EXPANSIONS || used + size > MAX_SYNCED_OUTPUT) return false
  shown.set(place, size)
  return true
}

/** Who looks at the text that a place stands in: somebody who writes it, somebody who may, or a reader. */
const standingIn = (place: HTMLElement): keyof typeof NEXT_STEP => {
  if (place.closest('.visual-editor')) return 'editor'
  return place.closest('[data-kw-editable]') ? 'canEdit' : 'reader'
}

/**
 * Where a shown block comes from, and for those who may, the way to change it there.
 * A reader who can edit neither page reads the block as part of this one.
 */
const headerOf = (source: Extract<SyncedBlockAnswer, { state: 'shown' }>['source'], place: HTMLElement): HTMLElement | null => {
  const header = element('div', 'kw-synced-header')
  if (source.canEdit || standingIn(place) !== 'reader') {
    const from = element('p', '')
    from.append(element('span', 'kw-synced-from', 'Synced from'), ' ', linkTo(`/${pathHref(source.path)}`, source.title))
    header.append(from)
  }
  if (source.canEdit) header.append(linkTo(`/_edit/${pathHref(source.path)}`, 'Edit at source', 'kw-synced-edit'))
  if (source.limited) header.append(element('p', 'wiki-media-note kw-synced-limited', LIMITED[source.limited]))
  if (!header.childElementCount) return null
  localizeBlocks(header)
  return header
}

/** A block inside a shown one has a source of its own, which is named too. */
const nameInner = async (place: HTMLElement): Promise<void> => {
  const answer = await ask({ page: place.dataset.kwSyncedPage ?? '', block: place.dataset.kwSyncedBlock ?? '' }).catch(() => null)
  const header = answer?.state === 'shown' && !place.querySelector(':scope > .kw-synced-header') ? headerOf(answer.source, place) : null
  if (header) place.prepend(header)
}

const draw = (place: HTMLElement, found: SyncedBlockAnswer): void => {
  // A block that the text has no room left for is answered like one of too many.
  const answer: SyncedBlockAnswer = takeRoom(place, found.state === 'shown' ? found.html.length : 0)
    ? found
    : { page: found.page, block: found.block, state: 'limit' }
  // The server numbers the anchors by the order it was asked in, which says nothing about a change.
  const standing = standingIn(place)
  const shows = answer.state === 'shown'
    ? [answer.html.replace(/sync\d+-/g, ''), answer.source.path, answer.source.title, answer.source.canEdit, answer.source.limited, standing].join('\n')
    : [SYNCED_STATE_NOTES[answer.state], standing].join('\n')
  place.dataset.kwSyncedState = answer.state
  if (drawn.get(place) === shows) return
  drawn.set(place, shows)
  if (answer.state !== 'shown') {
    showNote(place, SYNCED_STATE_NOTES[answer.state])
    if (answer.state === 'unavailable') {
      place.append(element('p', 'wiki-media-note', NEXT_STEP[standing]))
      localizeBlocks(place)
    }
    // What was listed from this place, as its headings, is gone with it.
    place.dispatchEvent(new CustomEvent(SYNCED_DRAWN, { bubbles: true }))
    return
  }
  // The server has made this HTML from Markdown, which cannot write HTML of its own.
  const body = element('div', 'kw-synced-body')
  // The same block can stand twice on a page, and its anchors must differ.
  body.innerHTML = isolateSyncedHtml(answer.html, `kw${instances += 1}`)
  const header = headerOf(answer.source, place)
  place.replaceChildren(...header ? [header, body] : [body])
  enhancers.get(place)?.(body)
  for (const inner of body.querySelectorAll<HTMLElement>('.kw-synced[data-kw-synced-state="shown"]')) void nameInner(inner)
  place.dispatchEvent(new CustomEvent(SYNCED_DRAWN, { bubbles: true }))
}

const load = async (place: HTMLElement): Promise<void> => {
  const ref = { page: place.dataset.kwSyncedPage ?? '', block: place.dataset.kwSyncedBlock ?? '' }
  try {
    const answer = await ask(ref)
    draw(place, answer)
  } catch {
    drawn.delete(place)
    showNote(place, FAILED)
    const retry = element('button', 'btn-ghost kw-synced-retry', 'Try again')
    retry.type = 'button'
    retry.addEventListener('click', () => {
      showNote(place, LOADING)
      void load(place)
    })
    place.append(retry)
    localizeBlocks(place)
    // Without a state, the next look at the text asks again.
    delete place.dataset.kwSyncedState
  }
}

let settling: ReturnType<typeof setTimeout> | null = null

/** Whatever was read may be out of date, or may now be allowed or not. */
export const refreshSyncedBlocks = (): void => {
  kept.clear()
  if (settling) return
  settling = setTimeout(() => {
    settling = null
    for (const place of document.querySelectorAll<HTMLElement>(ANSWERED)) void load(place)
  }, SETTLE_MS)
}

const listen = (): void => {
  if (listening) return
  listening = true
  // A change of any page: a source may have changed, gone or come back, also one inside another block.
  onWikiEvent(refreshSyncedBlocks)
  onAccessChange(refreshSyncedBlocks)
  onTokenChange(() => {
    // Nothing that was read with other rights stays on the screen while the answer is on its way.
    for (const place of document.querySelectorAll<HTMLElement>(ANSWERED)) {
      drawn.delete(place)
      showNote(place, LOADING)
    }
    refreshSyncedBlocks()
  })
}

export const enhanceSyncedBlocks = (root: HTMLElement, enhance: Enhance): void => {
  // A place that the server filled has a state already. One that was asked about here and is
  // another element now, as after undoing in an editor, is asked about again.
  const places = [...root.querySelectorAll<HTMLElement>(PLACES)].filter((place) =>
    place.dataset.kwSyncedState === undefined || (place.dataset.kwSyncedAsked !== undefined && !enhancers.has(place)))
  if (!places.length) return
  listen()
  const asked = new Set<string>()
  for (const place of places) {
    place.dataset.kwSyncedAsked = ''
    enhancers.set(place, enhance)
    texts.set(place, root)
    const key = `${place.dataset.kwSyncedPage}#${place.dataset.kwSyncedBlock}`
    asked.add(key)
    if (asked.size > MAX_SYNCED_REFERENCES) {
      delete place.dataset.kwSyncedAsked
      place.dataset.kwSyncedState = 'limit'
      showNote(place, SYNCED_STATE_NOTES.limit)
      continue
    }
    place.dataset.kwSyncedState = 'loading'
    // Until the answer is here, it says that it is on its way, not what a page without scripts says.
    if (!drawn.has(place)) showNote(place, LOADING)
    void load(place)
  }
}

/** For tests: forget what was read. */
export const forgetSyncedBlocks = (): void => {
  kept.clear()
  waiting = []
}
