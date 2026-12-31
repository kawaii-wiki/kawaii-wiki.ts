<script setup lang="ts">
/**
 * A form view: who can answer it now, and what it asks. The questions are settings of the view and are
 * saved with it; opening the form for answers is a step of its own.
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { type BaseProperty, type FormAudience, type FormConfig, type FormField as Question, FORM_LIMITS, askedFields, canAsk } from '@kawaii-wiki/core'
import { Api, type FormPublication } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useCopyUrl } from '@/composables/useCopyUrl'
import { useDialogs } from '@/composables/useDialogs'
import { titleProperty } from '@/lib/bases'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'

const props = defineProps<{ state: BaseState; editable: boolean }>()
const { t } = useI18n()
const copyUrl = useCopyUrl()
const dialogs = useDialogs()

const view = computed(() => props.state.view.value!)
const properties = computed<readonly BaseProperty[]>(() => props.state.base.value?.properties ?? [])

// ── Answers ──────────────────────────────────────────────────────────────────
const publication = shallowRef<FormPublication | null>(null)
const error = ref<string | null>(null)
const busy = ref(false)
/** Set while the choice of who can answer is being made. */
const choice = ref<{ audience: FormAudience; maxAnswers: number } | null>(null)

const load = async (id: string): Promise<void> => {
  try {
    const found = await Api.bases.form(id)
    if (id !== view.value.id) return
    publication.value = found
  } catch (cause) {
    error.value = friendlyError(cause)
  }
}
// Saving the view, or a change by someone else, can open or close the form.
watch(() => [view.value.id, view.value.version, props.state.base.value], ([id], before) => {
  if (!before || before[0] !== id) {
    publication.value = null
    choice.value = null
    error.value = null
  }
  void load(String(id))
}, { immediate: true })

const run = async (work: () => Promise<FormPublication>): Promise<void> => {
  busy.value = true
  error.value = null
  try {
    publication.value = await work()
    choice.value = null
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    busy.value = false
  }
}
const choose = (): void => {
  choice.value = { audience: publication.value?.audience ?? 'members', maxAnswers: publication.value?.maxAnswers ?? FORM_LIMITS.answers }
}
const open = (): Promise<void> => run(() => Api.bases.openForm(view.value.id, { ...choice.value! }))
const close = async (): Promise<void> => {
  if (!await dialogs.confirm({ message: t('formCloseConfirm'), danger: true, confirmLabel: t('formClose') })) return
  await run(() => Api.bases.closeForm(view.value.id))
}

const address = computed(() => publication.value?.token ? `${window.location.origin}/_form/${encodeURIComponent(publication.value.token)}` : '')
const closedTexts = {
  changed: 'formClosedChanged', owner: 'formClosedOwner', archived: 'formClosedArchived', sharing: 'formClosedSharing',
  restricted: 'formClosedRestricted', full: 'formClosedFull', closed: 'formNotTaking',
} as const
/** Closed for something that opening it again puts right. */
const canReopen = computed(() => publication.value?.closed === 'changed' || publication.value?.closed === 'owner')
const openLabel = computed(() => t(canReopen.value ? 'formReopen' : publication.value?.audience ? 'formChange' : 'formOpen'))
const blockedTexts = { site: 'formBlockedSite', space: 'formBlockedSpace', restricted: 'formBlockedRestricted', files: 'formBlockedFiles' } as const
const statusText = computed(() => {
  const found = publication.value
  if (!found?.audience) return t('formNeverOpened')
  if (found.closed) return t(closedTexts[found.closed])
  return t(found.audience === 'public' ? 'formOpenPublic' : 'formOpenMembers')
})

// ── Questions ────────────────────────────────────────────────────────────────
const config = computed<FormConfig>(() => props.state.config.value.form ?? { fields: [] })
const fields = computed(() => askedFields(config.value))
const propertyOf = (id: string): BaseProperty | undefined => id === 'title' ? titleProperty() : properties.value.find((property) => property.id === id)
const nameOf = (id: string): string => id === 'title' ? t('baseTitle') : propertyOf(id)?.name ?? ''
const askable = computed(() => properties.value.filter((property) => canAsk(property) && !fields.value.some((field) => field.property === property.id)))
const people = computed(() => properties.value.filter(({ type }) => type === 'person'))

const change = (patch: Partial<Record<keyof FormConfig, unknown>>): void => {
  const next = Object.fromEntries(Object.entries({ ...config.value, ...patch }).filter(([, value]) => value !== '' && value !== undefined))
  props.state.changeConfig({ form: next as unknown as FormConfig })
}
const changeField = (id: string, patch: Partial<Question>): void => change({
  fields: fields.value.map((field) => {
    if (field.property !== id) return field
    return Object.fromEntries(Object.entries({ ...field, ...patch }).filter(([, value]) => value !== '' && value !== false))
  }),
})
const move = (index: number, by: number): void => {
  const next = [...fields.value]
  const [field] = next.splice(index, 1)
  next.splice(index + by, 0, field!)
  change({ fields: next })
}
const adding = ref('')
const add = (id: string): void => {
  adding.value = ''
  if (id) change({ fields: [...fields.value, { property: id }] })
}
const text = (event: Event): string => (event.target as HTMLInputElement).value
</script>

<template>
  <div class="grid grid-cols-1 gap-6">
    <section class="grid gap-3 rounded-md border border-[var(--c-border)] p-3" :aria-labelledby="`form-answers-${view.id}`">
      <h3 :id="`form-answers-${view.id}`" class="text-base font-semibold">{{ t('formAnswers') }}</h3>
      <template v-if="publication">
        <p role="status">{{ publication.canEdit ? statusText : publication.token && !publication.closed ? t('formOpenMembers') : t('formNotTaking') }}</p>
        <p v-if="publication.canEdit && publication.audience" class="text-[var(--c-text-muted)]">
          {{ t('formAnswerCount', { count: publication.answers ?? 0, max: publication.maxAnswers ?? 0 }) }} · {{ t('formOpenedBy', { name: publication.owner ?? '' }) }}
        </p>
        <div v-if="publication.token && !publication.closed" class="flex flex-wrap items-center gap-2">
          <a class="btn-primary" :href="`/_form/${encodeURIComponent(publication.token)}`" target="_blank" rel="noopener">{{ t('formFillIn') }}</a>
          <button class="btn-ghost" type="button" @click="copyUrl(address, t('linkCopied'))">{{ t('formCopyLink') }}</button>
        </div>

        <form v-if="choice" class="grid gap-3 border-t border-[var(--c-border)] pt-3" @submit.prevent="open">
          <fieldset class="grid gap-2">
            <legend class="mb-1.5 font-medium">{{ t('formWho') }}</legend>
            <label class="flex items-start gap-2">
              <input v-model="choice.audience" class="mt-1" type="radio" value="members" name="form-audience" />
              <span>{{ t('formWhoMembers') }}<span class="block text-xs text-[var(--c-text-muted)]">{{ t('formWhoMembersHint') }}</span></span>
            </label>
            <label class="flex items-start gap-2">
              <input v-model="choice.audience" class="mt-1" type="radio" value="public" name="form-audience" :disabled="Boolean(publication.publicBlocked)" />
              <span>
                {{ t('formWhoPublic') }}
                <span class="block text-xs text-[var(--c-text-muted)]">{{ publication.publicBlocked ? t(blockedTexts[publication.publicBlocked]) : t('formWhoPublicHint') }}</span>
              </span>
            </label>
          </fieldset>
          <FormField :label="t('formMaxAnswers')" for-id="form-max-answers" :hint="t('formMaxAnswersHint')">
            <input id="form-max-answers" v-model.number="choice.maxAnswers" class="input max-w-40" type="number" min="1" :max="FORM_LIMITS.mostAnswers" required />
          </FormField>
          <p class="text-[var(--c-text-muted)]">{{ t('formYourRights') }}</p>
          <div class="flex flex-wrap justify-end gap-2">
            <button class="btn-ghost" type="button" @click="choice = null">{{ t('cancel') }}</button>
            <button class="btn-primary" type="submit" :disabled="busy">{{ t('formOpen') }}</button>
          </div>
        </form>
        <div v-else-if="publication.canEdit" class="flex flex-wrap items-center gap-2">
          <button class="btn-ghost" type="button" :disabled="state.dirty.value" @click="choose">{{ openLabel }}</button>
          <button v-if="publication.audience" class="btn-danger" type="button" :disabled="busy" @click="close">{{ t('formClose') }}</button>
          <span v-if="state.dirty.value" class="text-[var(--c-text-muted)]">{{ t('formSaveFirst') }}</span>
        </div>
      </template>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    </section>

    <section v-if="editable" class="grid grid-cols-1 gap-3" :aria-labelledby="`form-questions-${view.id}`">
      <h3 :id="`form-questions-${view.id}`" class="text-base font-semibold">{{ t('formQuestions') }}</h3>
      <FormField :label="t('formHeading')" :for-id="`form-title-${view.id}`">
        <input :id="`form-title-${view.id}`" class="input" :value="config.title ?? ''" :maxlength="FORM_LIMITS.title" :placeholder="view.name" @change="change({ title: text($event) })" />
      </FormField>
      <FormField :label="t('formDescription')" :for-id="`form-description-${view.id}`">
        <textarea :id="`form-description-${view.id}`" class="input min-h-20" rows="3" :value="config.description ?? ''" :maxlength="FORM_LIMITS.description" @change="change({ description: text($event) })"></textarea>
      </FormField>

      <ol class="grid grid-cols-1 divide-y divide-[var(--c-border)] rounded-md border border-[var(--c-border)]">
        <li v-for="(field, index) in fields" :key="field.property" class="grid grid-cols-1 gap-2 p-3">
          <div class="flex flex-wrap items-center gap-1">
            <span class="mr-auto min-w-0 break-words font-medium">{{ nameOf(field.property) }}</span>
            <button class="btn-ghost" type="button" :disabled="index === 0" :aria-label="t('baseMoveUp', { name: nameOf(field.property) })" @click="move(index, -1)">↑</button>
            <button class="btn-ghost" type="button" :disabled="index === fields.length - 1" :aria-label="t('baseMoveDown', { name: nameOf(field.property) })" @click="move(index, 1)">↓</button>
            <button
              v-if="field.property !== 'title'" class="btn-ghost" type="button" :aria-label="t('baseRemoveItem', { name: nameOf(field.property) })"
              @click="change({ fields: fields.filter((other) => other.property !== field.property) })"
            >×</button>
          </div>
          <p v-if="propertyOf(field.property)?.limited" class="text-sm text-amber-800 dark:text-amber-200">{{ t('baseAccessFormNote') }}</p>
          <label class="grid gap-1">
            <span>{{ t('formQuestion') }}</span>
            <input class="input" :value="field.label ?? ''" :maxlength="FORM_LIMITS.label" :placeholder="nameOf(field.property)" @change="changeField(field.property, { label: text($event) })" />
          </label>
          <label class="grid gap-1">
            <span>{{ t('formHelp') }}</span>
            <input class="input" :value="field.help ?? ''" :maxlength="FORM_LIMITS.help" @change="changeField(field.property, { help: text($event) })" />
          </label>
          <label class="flex items-center gap-2">
            <input
              type="checkbox" :checked="field.property === 'title' || field.required === true" :disabled="field.property === 'title'"
              @change="changeField(field.property, { required: ($event.target as HTMLInputElement).checked })"
            />
            {{ t('formAnswerRequired') }}
          </label>
        </li>
      </ol>
      <label v-if="askable.length && fields.length < FORM_LIMITS.fields" class="grid gap-1">
        <span>{{ t('formAddQuestion') }}</span>
        <select class="input" :value="adding" @change="add(text($event))">
          <option value="">{{ t('formChooseProperty') }}</option>
          <option v-for="property in askable" :key="property.id" :value="property.id">{{ property.name }}</option>
        </select>
      </label>
      <p class="text-[var(--c-text-muted)]">{{ t('formCannotAsk') }}</p>

      <FormField v-if="people.length" :label="t('formRespondent')" :for-id="`form-respondent-${view.id}`" :hint="t('formRespondentHint')">
        <select :id="`form-respondent-${view.id}`" class="input" :value="config.respondent ?? ''" @change="change({ respondent: text($event) })">
          <option value="">{{ t('formNoRespondent') }}</option>
          <option v-for="property in people" :key="property.id" :value="property.id">{{ property.name }}</option>
        </select>
      </FormField>
      <FormField :label="t('formThanks')" :for-id="`form-thanks-${view.id}`">
        <input :id="`form-thanks-${view.id}`" class="input" :value="config.thanks ?? ''" :maxlength="FORM_LIMITS.thanks" :placeholder="t('formReceived')" @change="change({ thanks: text($event) })" />
      </FormField>
    </section>
  </div>
</template>
