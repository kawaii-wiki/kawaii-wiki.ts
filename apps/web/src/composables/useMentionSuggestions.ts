import { onScopeDispose, ref, shallowRef } from 'vue'
import { pageMention } from '@kawaii-wiki/core'
import { Api, type MentionedUser } from '@/lib/api'

export type MentionOption =
  | { readonly kind: 'user'; readonly label: string; readonly user: MentionedUser }
  | { readonly kind: 'page'; readonly label: string; readonly detail: string; readonly insert: string }

export const mentionOptions = async (path: string, query: string, where: 'page' | 'comment'): Promise<MentionOption[]> => {
  const { users, pages } = await Api.mentions(path, query, where)
  return [
    ...users.map((user) => ({ kind: 'user' as const, label: user.name, user })),
    ...pages.map((page) => ({ kind: 'page' as const, label: page.title, detail: `/${page.path}`, insert: pageMention(page) })),
  ]
}

const TYPING_PAUSE_MS = 150

/** The people and pages for what is typed after an `@`. */
export const useMentionSuggestions = (path: () => string, where: 'page' | 'comment') => {
  const options = shallowRef<MentionOption[]>([])
  const active = ref(0)
  let timer: ReturnType<typeof setTimeout> | null = null
  let latest = 0

  const close = (): void => {
    latest += 1
    if (timer) clearTimeout(timer)
    options.value = []
    active.value = 0
  }
  const look = (query: string): void => {
    if (timer) clearTimeout(timer)
    const request = ++latest
    timer = setTimeout(async () => {
      const found = await mentionOptions(path(), query, where).catch(() => [])
      if (request !== latest) return
      options.value = found
      active.value = 0
    }, TYPING_PAUSE_MS)
  }
  const step = (by: number): void => {
    active.value = (active.value + by + options.value.length) % options.value.length
  }
  onScopeDispose(close)
  return { options, active, look, close, step }
}
