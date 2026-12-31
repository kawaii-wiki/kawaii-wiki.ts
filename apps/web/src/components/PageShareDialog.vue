<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Api, type CurrentPageShare, type PageShareOptions } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useCopyUrl } from '@/composables/useCopyUrl'
import { useToast } from '@/composables/useToast'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'

const props = defineProps<{ open: boolean; path: string; current: CurrentPageShare | null }>()
/** `changed`: the link is different now, or gone. */
const emit = defineEmits<{ close: []; changed: [] }>()

const { t } = useI18n()
const toast = useToast()
const copyUrl = useCopyUrl()

const includeSubpages = ref(false)
const allowIndexing = ref(false)
const expires = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
/** What waits for a second click. */
const confirming = ref<'rotate' | 'revoke' | null>(null)
const form = ref<HTMLElement | null>(null)

/** A control that goes away or is disabled would drop the focus out of the dialog, so it moves on. */
async function focus(name: string): Promise<void> {
  await nextTick()
  form.value?.querySelector<HTMLElement>(`[data-focus="${name}"]`)?.focus()
}

const ask = (what: 'rotate' | 'revoke' | null): void => {
  confirming.value = what
  void focus(what ? 'keep' : 'close')
}

const share = computed(() => props.current?.share ?? null)
const openedBy = computed(() => props.current?.openedBy ?? [])
const blocked = computed(() => {
  const reason = props.current?.blockedBy
  if (!reason) return null
  return t(reason === 'site' ? 'shareBlockedSite' : reason === 'space' ? 'shareBlockedSpace' : 'shareBlockedRestricted')
})
/** Whether what the link would open shows blocks of pages that it does not open. */
const borrowed = computed(() => props.current?.borrows?.[includeSubpages.value ? 'subpages' : 'page'] ?? false)
const url = computed(() => share.value ? `${window.location.origin}/_share/${encodeURIComponent(share.value.token)}` : '')

/** The day in the reader's own time zone, as a date field holds it. */
const dayOf = (at: number): string => {
  const date = new Date(at)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}
const savedDay = computed(() => share.value?.expiresAt ? dayOf(share.value.expiresAt) : '')
const today = computed(() => dayOf(Date.now()))
const isUnchanged = computed(() => Boolean(share.value)
  && includeSubpages.value === share.value!.includeSubpages
  && allowIndexing.value === share.value!.allowIndexing
  && expires.value === savedDay.value)

/** The link works until the end of the chosen day. A day that stays keeps its exact time. */
const chosen = (): PageShareOptions => ({
  includeSubpages: includeSubpages.value,
  allowIndexing: allowIndexing.value,
  ...(expires.value === savedDay.value ? {} : { expiresAt: expires.value ? new Date(`${expires.value}T23:59:59`).getTime() : null }),
})

function reset(): void {
  includeSubpages.value = share.value?.includeSubpages ?? false
  allowIndexing.value = share.value?.allowIndexing ?? false
  expires.value = savedDay.value
  confirming.value = null
}

async function run(change: () => Promise<string>): Promise<void> {
  busy.value = true
  error.value = null
  try {
    toast.success(await change())
    emit('changed')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
    ask(null)
  }
}

const copy = (): Promise<void> => copyUrl(url.value, t('shareLinkCopied'))

const create = (): Promise<void> => run(async () => {
  const made = await Api.createPageShare(props.path, chosen())
  await copyUrl(`${window.location.origin}/_share/${encodeURIComponent(made.token)}`, t('shareLinkCopied'))
  return t('shareSaved')
})

const save = (): Promise<void> => run(async () => {
  await Api.updatePageShare(share.value!.token, chosen())
  return t('shareSaved')
})

const confirm = (): Promise<void> => run(async () => {
  if (confirming.value === 'rotate') {
    await Api.rotatePageShare(share.value!.token)
    return t('shareRotated')
  }
  await Api.revokePageShare(share.value!.token)
  return t('shareStopped')
})

const close = (): void => {
  if (!busy.value) emit('close')
}

watch(() => [props.open, props.path] as const, () => {
  error.value = null
  reset()
}, { immediate: true })
watch(share, reset)
</script>

<template>
  <ModalDialog
    :open="open"
    :title="t('publicLink')"
    panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4"
    @close="close"
  >
    <form ref="form" class="grid gap-4" @submit.prevent="share ? save() : create()">
      <div>
        <h2 class="text-lg font-semibold">{{ t('publicLink') }}</h2>
        <p class="mt-1 break-all font-mono text-sm text-[var(--c-text-muted)]">/{{ path }}</p>
      </div>
      <div v-if="openedBy.length" class="text-sm">
        <p>{{ t('shareThrough') }}</p>
        <ul class="mt-1 list-disc pl-5">
          <li v-for="above in openedBy" :key="above.path" class="break-words">
            <RouterLink class="quiet-link" :to="'/' + above.path" @click="close">{{ above.title }}</RouterLink>
          </li>
        </ul>
      </div>

      <p v-if="blocked" class="text-sm">{{ blocked }}</p>
      <template v-else>
        <FormField v-if="share" :label="t('shareLink')" for-id="page-share-url">
          <div class="flex flex-wrap gap-2">
            <input
              id="page-share-url"
              class="input min-w-0 flex-[1_1_12rem] font-mono text-sm"
              readonly
              :value="url"
              @focus="($event.target as HTMLInputElement).select()"
            />
            <button class="btn-ghost" type="button" @click="copy">{{ t('copyShareLink') }}</button>
          </div>
        </FormField>
        <p v-else class="text-sm text-[var(--c-text-muted)]">{{ t('shareConfirm') }}</p>

        <label class="flex items-start gap-2 text-sm">
          <input v-model="includeSubpages" class="mt-1 shrink-0" type="checkbox" />
          <span>
            <span class="block font-medium">{{ t('shareSubpages') }}</span>
            <span class="block text-[var(--c-text-muted)]">{{ t('shareSubpagesHint') }}</span>
          </span>
        </label>
        <div v-if="share?.includeSubpages && share.subpages" class="grid gap-1 text-sm text-[var(--c-text-muted)]">
          <p>{{ t('shareOpenCount', { count: share.subpages.open }) }}</p>
          <template v-if="share.subpages.closed">
            <p>{{ t('shareClosedCount', { count: share.subpages.closed }) }}</p>
            <p>{{ t('shareIncludeMoved') }}</p>
          </template>
        </div>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="allowIndexing" class="mt-1 shrink-0" type="checkbox" />
          <span class="font-medium">{{ t('shareIndexing') }}</span>
        </label>
        <FormField :label="t('shareExpires')" for-id="page-share-expires">
          <input id="page-share-expires" v-model="expires" class="input w-48 max-w-full" type="date" :min="today" />
        </FormField>
        <p v-if="borrowed" class="text-sm">{{ t('syncedShareNote') }}</p>
      </template>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>

      <div v-if="confirming" class="grid gap-3 border-t border-[var(--c-border)] pt-3" role="alert">
        <p class="text-sm">{{ t(confirming === 'rotate' ? 'shareRotateConfirm' : 'revokeShareConfirm') }}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <button class="btn-ghost" type="button" data-focus="keep" :disabled="busy" @click="ask(null)">{{ t('cancel') }}</button>
          <button :class="confirming === 'revoke' ? 'btn-danger-solid' : 'btn-primary'" type="button" :disabled="busy" @click="confirm">
            {{ t(confirming === 'rotate' ? 'shareRotate' : 'revokeShare') }}
          </button>
        </div>
      </div>
      <div v-else class="flex flex-wrap items-center justify-end gap-2">
        <div v-if="share" class="mr-auto flex flex-wrap gap-2">
          <button class="btn-ghost" type="button" :disabled="busy" @click="ask('rotate')">{{ t('shareRotate') }}</button>
          <button class="btn-danger" type="button" :disabled="busy" @click="ask('revoke')">{{ t('revokeShare') }}</button>
        </div>
        <button class="btn-ghost" type="button" data-focus="close" :disabled="busy" @click="close">{{ t('close') }}</button>
        <button v-if="share && !blocked" class="btn-primary" type="submit" :disabled="busy || isUnchanged">{{ t('shareSave') }}</button>
        <button v-else-if="!blocked" class="btn-primary" type="submit" :disabled="busy || !current">{{ t('createShareLink') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
