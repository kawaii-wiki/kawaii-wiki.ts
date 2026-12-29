import { computed, ref, watch, type Ref } from 'vue'
import { Api, type CommentPlace, type CommentPolicyView, type PageComment } from '@/lib/api'
import { draftsOf, moveDrafts } from '@/lib/commentDrafts'
import { threadsOf, type Thread } from '@/lib/commentThreads'
import { friendlyError } from '@/lib/friendlyErrors'
import { useAuth } from '@/stores/auth'

const NO_POLICY: CommentPolicyView = { mode: 'authenticated', visible: false, writable: false, groupKey: null, manageable: false, archived: false }

/** The comments of a page, for everything on the screen that shows them. */
export const usePageComments = (path: Readonly<Ref<string>>) => {
  const auth = useAuth()
  const comments = ref<PageComment[]>([])
  const policy = ref<CommentPolicyView>(NO_POLICY)
  const loading = ref(false)
  /** The page whose comments are here. */
  const loadedPath = ref<string | null>(null)
  const error = ref<string | null>(null)
  const kept = () => draftsOf(auth.user?.id ?? null, path.value)
  let latest = 0

  const load = async (): Promise<void> => {
    const request = ++latest
    const wanted = path.value
    if (!wanted) return
    loading.value = loadedPath.value !== wanted
    try {
      const result = await Api.comments(wanted)
      if (request !== latest) return
      comments.value = result.comments
      // Without seeing the comments, nobody could see what became of their own.
      policy.value = { ...result.policy, writable: result.policy.writable && result.policy.visible }
      loadedPath.value = wanted
      error.value = null
    } catch (reason) {
      if (request === latest) error.value = friendlyError(reason)
    } finally {
      if (request === latest) loading.value = false
    }
  }

  watch(path, () => {
    comments.value = []
    policy.value = NO_POLICY
    loadedPath.value = null
    void load()
  }, { immediate: true })

  const put = (comment: PageComment): PageComment => {
    const known = comments.value.some(({ id }) => id === comment.id)
    comments.value = known ? comments.value.map((item) => (item.id === comment.id ? comment : item)) : [...comments.value, comment]
    return comment
  }

  const isAuthor = (comment: PageComment): boolean => Boolean(auth.user && auth.user.id === comment.authorId)

  return {
    comments,
    policy,
    loading,
    loadedPath,
    error,
    /** Unsent texts by the field they are written in. They survive closing a panel and leaving the view. */
    get drafts() { return kept().texts },
    /** What the comment that was begun in the editor is about. */
    begunAt: () => kept().place,
    beginAt: (place: CommentPlace | null): void => { kept().place = place },
    /** Before `path` changes because the page was moved. */
    moveDrafts: (to: string): void => moveDrafts(auth.user?.id ?? null, path.value, to),
    load,
    threads: computed(() => threadsOf(comments.value)),
    canChange: (comment: PageComment): boolean => !policy.value.archived && !comment.deleted && (auth.isAdmin || isAuthor(comment)),
    /** Resolve, reopen, or attach. */
    canManage: ({ root }: Thread): boolean => !policy.value.archived && (policy.value.manageable || auth.isAdmin || isAuthor(root)),
    add: async (body: string, about: { threadId?: string; anchor?: CommentPlace } = {}) => put(await Api.createComment(path.value, body, about)),
    edit: async (id: string, body: string) => put(await Api.updateComment(id, body)),
    setResolved: async ({ root }: Thread, resolved: boolean) => put(await (resolved ? Api.resolveComment(root.id) : Api.reopenComment(root.id))),
    attach: async ({ root }: Thread, place: CommentPlace) => put(await Api.attachComment(root.id, place)),
    /** The first comment of a thread stays as an empty one while it has answers, so the server is asked again. */
    remove: async (id: string) => {
      await Api.deleteComment(id)
      await load()
    },
  }
}

export type PageComments = ReturnType<typeof usePageComments>
