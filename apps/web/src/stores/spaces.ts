import { isPersonalPath, spaceKeyOf } from '@kawaii-wiki/core'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { Api, type SpaceView } from '@/lib/api'
import { useAuth } from './auth'

const canEditIn = ({ role }: SpaceView): boolean => role === 'editor' || role === 'full'

/**
 * The spaces that the reader knows of, and what the interface offers there.
 * The server decides again about every request.
 */
export const useSpaces = defineStore('spaces', () => {
  const auth = useAuth()
  const list = shallowRef<SpaceView[]>([])
  const reader = computed(() => auth.user?.id ?? null)
  const loadedFor = ref<string | null | undefined>()
  /** Whether the list was made for the person who is signed in now. */
  const loaded = computed(() => loadedFor.value === reader.value)
  const byKey = computed(() => new Map(list.value.map((space) => [space.key, space])))

  const personal = computed(() => list.value.find(({ type }) => type === 'personal'))
  const canEditSomewhere = computed(() =>
    auth.canEdit || list.value.some((space) => space.state === 'active' && canEditIn(space)))
  /** Where the reader can put a page. */
  const editable = computed(() => list.value.filter(({ key }) => canEditAt(key)))

  const at = (path: string): SpaceView | undefined => byKey.value.get(spaceKeyOf(path))
  const nameOf = (key: string): string => byKey.value.get(key)?.name ?? key

  function canEditAt(path: string): boolean {
    const space = at(path)
    if (!space) return auth.canEdit && !isPersonalPath(path)
    if (space.state !== 'active') return false
    return canEditIn(space) || (space.access === 'site' && auth.canEdit)
  }

  let generation = 0
  async function refresh(): Promise<void> {
    const current = ++generation
    const wantedFor = reader.value
    const next = await Api.spaces().catch((): SpaceView[] => [])
    if (current !== generation) return
    list.value = next
    loadedFor.value = wantedFor
  }

  return { list, loaded, personal, editable, canEditSomewhere, at, nameOf, canEditAt, refresh }
})
