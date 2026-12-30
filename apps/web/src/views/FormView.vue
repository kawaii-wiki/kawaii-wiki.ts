<script setup lang="ts">
/** A form of a Base, for whoever has its address. It shows what the form asks and nothing about the Base. */
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { FORM_LIMITS } from '@kawaii-wiki/core'
import { Api, ApiClientError, type FormQuestion, type FormToFill } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'
import Skeleton from '@/components/Skeleton.vue'

/** The server refuses what comes sooner after the form than a person can write. */
const MINIMUM_MS = 2_100

const route = useRoute()
const { t } = useI18n()
const token = computed(() => String(route.params.token ?? ''))

type Answer = string | number | boolean | string[]
const state = ref<'loading' | 'open' | 'sent' | 'signin' | 'closed' | 'failed'>('loading')
const form = shallowRef<FormToFill | null>(null)
const answers = ref<Record<string, Answer>>({})
const files = ref<Record<string, { id: string; name: string }[]>>({})
/** A field that people do not see. */
const website = ref('')
const problem = ref<{ message: string; field?: string } | null>(null)
const closedReason = ref('')
const sending = ref(false)
const uploading = ref(0)
const root = ref<HTMLElement | null>(null)
let loadedAt = 0

const labelOf = (question: FormQuestion): string => question.label || t('baseTitle')

/** Asks for the form, and keeps what was written when only the ticket was too old. */
const load = async (keep = false): Promise<void> => {
  const wanted = token.value
  if (!keep) {
    state.value = 'loading'
    answers.value = {}
    files.value = {}
  }
  try {
    const found = await Api.forms.read(wanted)
    if (wanted !== token.value) return
    form.value = found
    loadedAt = Date.now()
    state.value = 'open'
  } catch (cause) {
    if (wanted !== token.value) return
    const kind = cause instanceof ApiClientError ? cause.kind : undefined
    state.value = kind === 'unauthorized' ? 'signin' : kind === 'not_found' || kind === 'conflict' ? 'closed' : 'failed'
    closedReason.value = kind === 'conflict' ? friendlyError(cause) : t('formNotOpen')
    problem.value = kind === 'unauthorized' || kind === 'not_found' || kind === 'conflict' ? null : { message: friendlyError(cause) }
  }
}
watch(token, () => {
  problem.value = null
  void load()
}, { immediate: true })

const another = (): Promise<void> => {
  problem.value = null
  return load()
}

const valueOf = (question: FormQuestion): unknown => {
  const given = answers.value[question.id]
  if (question.type === 'file') return files.value[question.id]?.length ? files.value[question.id]!.map(({ id }) => id) : undefined
  if (given === undefined || given === '' || given === false || (Array.isArray(given) && !given.length)) return undefined
  if (question.type === 'number') return Number(given)
  if (question.type === 'date') return question.withTime ? { start: given, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } : { start: given }
  return given
}

const upload = async (question: FormQuestion, input: HTMLInputElement): Promise<void> => {
  const chosen = [...input.files ?? []]
  if (!chosen.length) return
  uploading.value += 1
  problem.value = null
  try {
    for (const file of chosen) {
      const added = await Api.uploadAsset(file, undefined, form.value?.uploadPath)
      const kept = question.multiple ? files.value[question.id] ?? [] : []
      files.value = { ...files.value, [question.id]: [...kept, { id: added.id, name: added.filename }] }
    }
  } catch (cause) {
    problem.value = { message: friendlyError(cause), field: question.id }
  } finally {
    uploading.value -= 1
    input.value = ''
  }
}
const removeFile = (question: FormQuestion, id: string): void => {
  files.value = { ...files.value, [question.id]: (files.value[question.id] ?? []).filter((file) => file.id !== id) }
}

const toggle = (id: string, option: string, on: boolean): void => {
  const chosen = (answers.value[id] ?? []) as string[]
  answers.value = { ...answers.value, [id]: on ? [...chosen, option] : chosen.filter((item) => item !== option) }
}

const showProblem = async (): Promise<void> => {
  await nextTick()
  const field = problem.value?.field
  const target = field ? root.value?.querySelector<HTMLElement>(`[data-field="${CSS.escape(field)}"] :is(input, select, textarea)`) : null
  target?.focus()
}

const send = async (): Promise<void> => {
  const current = form.value
  if (!current || sending.value) return
  sending.value = true
  problem.value = null
  try {
    const wait = MINIMUM_MS - (Date.now() - loadedAt)
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    const values = Object.fromEntries(current.fields.flatMap((question) => {
      const value = valueOf(question)
      return value === undefined ? [] : [[question.id, value]]
    }))
    await Api.forms.submit(token.value, { ticket: current.ticket, values, ...(website.value ? { website: website.value } : {}) })
    state.value = 'sent'
  } catch (cause) {
    const field = cause instanceof ApiClientError ? cause.field : undefined
    problem.value = { message: friendlyError(cause), ...(field ? { field } : {}) }
    // A ticket that is too old is replaced, and what was written stays.
    if (field === 'ticket') await load(true)
    else await showProblem()
  } finally {
    sending.value = false
  }
}
const errorOf = (id: string): string | null => problem.value?.field === id ? problem.value.message : null
const inputType = (type: FormQuestion['type']): string => type === 'email' ? 'email' : type === 'url' ? 'url' : type === 'phone' ? 'tel' : 'text'
const loginLink = computed(() => ({ name: 'login', query: { redirect: route.fullPath } }))
</script>

<template>
  <div ref="root" class="mx-auto grid w-full max-w-xl grid-cols-1 gap-4 px-4 py-8">
    <Skeleton v-if="state === 'loading'" :label="t('loading')" :lines="5" />

    <template v-else-if="state === 'signin'">
      <h1 class="page-title">{{ t('formSignInNeeded') }}</h1>
      <RouterLink class="btn-primary justify-self-start" :to="loginLink">{{ t('signIn') }}</RouterLink>
    </template>

    <template v-else-if="state === 'closed'">
      <h1 class="page-title">{{ t('formNotOpenTitle') }}</h1>
      <p>{{ closedReason }}</p>
    </template>

    <template v-else-if="state === 'failed'">
      <p role="alert">{{ problem?.message }}</p>
      <button class="btn-ghost justify-self-start" type="button" @click="another">{{ t('retry') }}</button>
    </template>

    <template v-else-if="form && state === 'sent'">
      <h1 class="page-title break-words">{{ form.title }}</h1>
      <p class="whitespace-pre-line break-words" role="status">{{ form.thanks || t('formReceived') }}</p>
      <button class="btn-ghost justify-self-start" type="button" @click="another">{{ t('formAnother') }}</button>
    </template>

    <template v-else-if="form">
      <h1 class="page-title break-words">{{ form.title }}</h1>
      <p v-if="form.description" class="whitespace-pre-line break-words">{{ form.description }}</p>
      <form class="grid grid-cols-1 gap-5" @submit.prevent="send">
        <div v-for="question in form.fields" :key="question.id" :data-field="question.id" class="min-w-0">
          <label v-if="question.type === 'checkbox'" class="flex items-start gap-2">
            <input
              type="checkbox" class="mt-1" :required="question.required" :checked="answers[question.id] === true"
              @change="answers[question.id] = ($event.target as HTMLInputElement).checked"
            />
            <span class="min-w-0 break-words">
              <span class="text-sm font-medium">{{ labelOf(question) }}<template v-if="question.required"> {{ t('formRequired') }}</template></span>
              <span v-if="question.help" class="block text-xs text-[var(--c-text-muted)]">{{ question.help }}</span>
              <span v-if="errorOf(question.id)" class="block text-xs text-red-700 dark:text-red-400">{{ errorOf(question.id) }}</span>
            </span>
          </label>

          <fieldset v-else-if="question.type === 'multi_select'" class="grid gap-1.5">
            <legend class="mb-1.5 break-words text-sm font-medium">{{ labelOf(question) }}<template v-if="question.required"> {{ t('formRequired') }}</template></legend>
            <label v-for="option in question.options" :key="option.id" class="flex items-center gap-2">
              <input
                type="checkbox" :checked="((answers[question.id] ?? []) as string[]).includes(option.id)"
                @change="toggle(question.id, option.id, ($event.target as HTMLInputElement).checked)"
              />
              <span class="min-w-0 break-words">{{ option.name }}</span>
            </label>
            <p v-if="errorOf(question.id)" class="text-xs text-red-700 dark:text-red-400">{{ errorOf(question.id) }}</p>
            <p v-else-if="question.help" class="text-xs text-[var(--c-text-muted)]">{{ question.help }}</p>
          </fieldset>

          <FormField
            v-else :for-id="`form-field-${question.id}`" :error="errorOf(question.id)" :hint="question.help"
            :label="question.required ? `${labelOf(question)} ${t('formRequired')}` : labelOf(question)"
          >
            <textarea
              v-if="question.type === 'long_text'" :id="`form-field-${question.id}`" class="input min-h-28" rows="5"
              :required="question.required" :maxlength="FORM_LIMITS.longText"
              :value="String(answers[question.id] ?? '')" @input="answers[question.id] = ($event.target as HTMLTextAreaElement).value"
            ></textarea>
            <select
              v-else-if="question.type === 'select' || question.type === 'status'" :id="`form-field-${question.id}`" class="input" :required="question.required"
              :value="answers[question.id] ?? ''" @change="answers[question.id] = ($event.target as HTMLSelectElement).value"
            >
              <option value="">{{ t('formNotChosen') }}</option>
              <option v-for="option in question.options" :key="option.id" :value="option.id">{{ option.name }}</option>
            </select>
            <input
              v-else-if="question.type === 'number'" :id="`form-field-${question.id}`" v-model="answers[question.id]" class="input" type="number" step="any"
              :required="question.required"
            />
            <input
              v-else-if="question.type === 'date'" :id="`form-field-${question.id}`" v-model="answers[question.id]" class="input" :type="question.withTime ? 'datetime-local' : 'date'"
              :required="question.required"
            />
            <div v-else-if="question.type === 'file'" class="grid gap-2">
              <ul v-if="files[question.id]?.length" class="grid gap-1">
                <li v-for="file in files[question.id]" :key="file.id" class="flex items-center gap-2">
                  <span class="min-w-0 flex-1 break-all">{{ file.name }}</span>
                  <button class="btn-ghost" type="button" :aria-label="t('baseRemoveItem', { name: file.name })" @click="removeFile(question, file.id)">×</button>
                </li>
              </ul>
              <input
                :id="`form-field-${question.id}`" class="input" type="file" :multiple="question.multiple" :required="question.required && !files[question.id]?.length"
                :disabled="uploading > 0" @change="upload(question, $event.target as HTMLInputElement)"
              />
            </div>
            <input
              v-else :id="`form-field-${question.id}`" v-model="answers[question.id]" class="input" :type="inputType(question.type)" :required="question.required"
              :maxlength="question.type === 'title' ? FORM_LIMITS.rowTitle : FORM_LIMITS.longText"
            />
          </FormField>
        </div>
        <!-- Out of sight and out of reach of the keyboard and of screen readers: a script fills it in. -->
        <div class="absolute -left-[10000px] h-px w-px overflow-hidden" aria-hidden="true">
          <label>{{ t('formLeaveEmpty') }}<input v-model="website" type="text" name="website" tabindex="-1" autocomplete="off" /></label>
        </div>
        <p v-if="problem && (!problem.field || !form.fields.some((question) => question.id === problem?.field))" class="text-red-700 dark:text-red-400" role="alert">{{ problem.message }}</p>
        <p v-if="uploading" role="status">{{ t('formUploading') }}</p>
        <button class="btn-primary justify-self-start" type="submit" :disabled="sending || uploading > 0">{{ sending ? t('formSending') : t('formSend') }}</button>
      </form>
    </template>
  </div>
</template>
