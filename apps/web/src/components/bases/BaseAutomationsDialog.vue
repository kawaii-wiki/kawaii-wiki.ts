<script setup lang="ts">
/** What happens by itself when a row of a Base is added or changed, and what has happened lately. */
import { computed, ref, shallowRef, watch } from 'vue'
import { type AutomationAction, type AutomationTrigger, type BaseProperty, type ButtonAction, type Json, AUTOMATION_LIMITS, canMatchValue, canTrigger } from '@kawaii-wiki/core'
import { Api, type AutomationRunView, type AutomationView, type BaseDetail, type BaseReferences } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { type MessageKey, formatDateTime, useI18n } from '@/lib/i18n'
import { localizeServerError } from '@/lib/serverErrors'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import BaseButtonSettings from './BaseButtonSettings.vue'

const props = defineProps<{ open: boolean; base: BaseDetail; references: BaseReferences }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const automations = shallowRef<AutomationView[] | null>(null)
const runs = shallowRef<AutomationRunView[]>([])
const baseNames = shallowRef<Record<string, string>>({})
const error = ref<string | null>(null)
const busy = ref(false)
const deleting = ref<string | null>(null)

interface Draft {
  /** Null for a new one. */
  id: string | null
  name: string
  enabled: boolean
  when: 'row_added' | 'row_changed'
  property: string
  /** What the property has to become. Empty: any change. */
  value: string
  webhook: boolean
}
const draft = ref<Draft | null>(null)
/** The actions that the editor starts from, and those that it holds now. */
const startActions = shallowRef<ButtonAction[] | null>(null)
let actions: ButtonAction[] = []

const watched = computed(() => props.base.properties.filter(canTrigger))
const watchedProperty = computed<BaseProperty | undefined>(() => watched.value.find(({ id }) => id === draft.value?.property))
const valueChoices = computed(() => {
  const property = watchedProperty.value
  if (!property || !canMatchValue(property)) return null
  if (property.type === 'checkbox') return [{ id: 'true', name: t('automationChecked') }, { id: 'false', name: t('automationUnchecked') }]
  return property.config.options ? property.config.options.map(({ id, name }) => ({ id, name })) : null
})
const nameOf = (id: string): string => props.base.properties.find((property) => property.id === id)?.name ?? t('automationGone')

const load = async (): Promise<void> => {
  try {
    const found = await Api.bases.automations(props.base.id)
    automations.value = found.automations
    runs.value = found.runs
  } catch (cause) {
    error.value = friendlyError(cause)
  }
}
watch(() => props.open, (open) => {
  if (!open) return
  automations.value = null
  runs.value = []
  draft.value = null
  deleting.value = null
  error.value = null
  void load()
  void Api.bases.list()
    .then((found) => { baseNames.value = Object.fromEntries(found.map(({ id, name }) => [id, name])) })
    .catch((cause: unknown) => { error.value = friendlyError(cause) })
}, { immediate: true })

const run = async (work: () => Promise<void>): Promise<void> => {
  busy.value = true
  error.value = null
  try {
    await work()
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    busy.value = false
  }
}

const valueText = (property: string, value: Json | undefined): string => {
  if (typeof value === 'boolean') return t(value ? 'automationChecked' : 'automationUnchecked')
  const options = props.base.properties.find(({ id }) => id === property)?.config.options
  return options?.find(({ id }) => id === value)?.name ?? String(value)
}
const triggerText = (trigger: AutomationTrigger): string => trigger.type === 'row_added' ? t('automationWhenAdded')
  : trigger.value === undefined ? t('automationWhenChanged', { property: nameOf(trigger.property) })
    : t('automationWhenBecomes', { property: nameOf(trigger.property), value: valueText(trigger.property, trigger.value) })
const actionText = (action: AutomationAction): string => action.type === 'set' ? t('automationSets', { property: nameOf(action.property) })
  : action.type === 'add_row' ? t('automationAddsRow', { base: baseNames.value[action.base] ?? t('automationGone') })
    : t('automationTells')

const edit = (automation: AutomationView | null, copy = false): void => {
  error.value = null
  const trigger = automation?.trigger
  const writes = automation?.actions.filter((action): action is ButtonAction => action.type !== 'webhook')
  startActions.value = writes ?? null
  actions = writes ?? []
  draft.value = {
    id: automation && !copy ? automation.id : null,
    name: automation ? copy ? t('automationCopyName', { name: automation.name }).slice(0, AUTOMATION_LIMITS.name) : automation.name : '',
    enabled: automation?.enabled ?? true,
    when: trigger?.type ?? 'row_added',
    property: trigger?.type === 'row_changed' ? trigger.property : watched.value[0]?.id ?? '',
    value: trigger?.type === 'row_changed' && trigger.value !== undefined ? String(trigger.value) : '',
    webhook: automation?.actions.some(({ type }) => type === 'webhook') ?? false,
  }
}
/** The editor of the actions takes a property of the button type. */
const asButton = computed<BaseProperty | null>(() => startActions.value
  ? { id: 'automation', name: draft.value?.name ?? '', type: 'button', config: { button: { actions: startActions.value } } }
  : null)
const keepActions = (config: Record<string, unknown>): void => { actions = (config as { button: { actions: ButtonAction[] } }).button.actions }

const triggerOf = ({ when, value }: Draft): AutomationTrigger => {
  if (when === 'row_added') return { type: 'row_added' }
  const property = watchedProperty.value
  if (!property || value === '' || !canMatchValue(property)) return { type: 'row_changed', property: draft.value!.property }
  const typed: Json = property.type === 'checkbox' ? value === 'true' : property.type === 'number' ? Number(value) : value
  return { type: 'row_changed', property: property.id, value: typed }
}
const save = (): Promise<void> => run(async () => {
  const current = draft.value!
  const body = {
    name: current.name, enabled: current.enabled, trigger: triggerOf(current),
    actions: [...actions, ...(current.webhook ? [{ type: 'webhook' }] : [])],
  }
  await (current.id ? Api.bases.updateAutomation(props.base.id, current.id, body) : Api.bases.addAutomation(props.base.id, body))
  draft.value = null
  await load()
})
const toggle = (automation: AutomationView): Promise<void> => run(async () => {
  await Api.bases.updateAutomation(props.base.id, automation.id, { enabled: !automation.enabled })
  await load()
})
const remove = (automation: AutomationView): Promise<void> => run(async () => {
  await Api.bases.removeAutomation(props.base.id, automation.id)
  deleting.value = null
  await load()
})

const statusLabels = { pending: 'automationPending', succeeded: 'automationSucceeded', failed: 'automationFailed', skipped: 'automationSkipped' } as const
const problemLabels: Readonly<Record<string, MessageKey>> = {
  disabled: 'automationProblemDisabled', loop: 'automationProblemLoop', limit: 'automationProblemLimit', forbidden: 'automationProblemForbidden',
  unauthorized: 'automationProblemForbidden', validation: 'automationProblemSettings', not_found: 'automationProblemMissing',
  conflict: 'automationProblemConflict', rate_limited: 'automationProblemBusy', internal: 'automationProblemServer',
}
const text = (event: Event): string => (event.target as HTMLSelectElement).value
const tokenNames = computed(() => ({ me: t('automationMe'), today: t('automationToday'), now: t('automationNow') }))
</script>

<template>
  <ModalDialog :open="open" :title="t('baseAutomations')" panel-class="card max-h-[calc(100vh-2rem)] w-full max-w-lg overflow-y-auto p-4" @close="emit('close')">
    <div v-if="!draft" class="grid grid-cols-1 gap-4 text-sm">
      <h2 class="text-lg font-semibold">{{ t('baseAutomations') }}</h2>
      <p class="text-[var(--c-text-muted)]">{{ t('automationsExplain') }}</p>
      <p v-if="base.locked">{{ t('automationsLocked') }}</p>
      <p v-if="automations && !automations.length">{{ t('automationsNone') }}</p>
      <ul v-if="automations?.length" class="grid grid-cols-1 divide-y divide-[var(--c-border)] rounded-md border border-[var(--c-border)]">
        <li v-for="automation in automations" :key="automation.id" class="grid gap-2 p-3">
          <p class="break-words">
            <span class="font-medium">{{ automation.name }}</span>
            <span v-if="!automation.enabled" class="text-[var(--c-text-muted)]"> ({{ t('automationOff') }})</span>
          </p>
          <p class="break-words">{{ triggerText(automation.trigger) }} → {{ automation.actions.map(actionText).join(t('listSeparator')) }}</p>
          <p class="break-words text-[var(--c-text-muted)]">{{ t('automationRunsAs', { name: automation.owner.name }) }}</p>
          <div v-if="deleting === automation.id" class="flex flex-wrap items-center gap-2" role="alert">
            <span class="mr-auto">{{ t('automationDeleteConfirm', { name: automation.name }) }}</span>
            <button class="btn-ghost" type="button" @click="deleting = null">{{ t('cancel') }}</button>
            <button class="btn-danger-solid" type="button" :disabled="busy" @click="remove(automation)">{{ t('automationDelete') }}</button>
          </div>
          <div v-else class="flex flex-wrap gap-1">
            <button class="btn-ghost" type="button" :disabled="busy || (base.locked && !automation.enabled)" :aria-label="t(automation.enabled ? 'automationTurnOffNamed' : 'automationTurnOnNamed', { name: automation.name })" @click="toggle(automation)">
              {{ automation.enabled ? t('automationTurnOff') : t('automationTurnOn') }}
            </button>
            <template v-if="!base.locked">
              <button class="btn-ghost" type="button" :aria-label="t('automationEditNamed', { name: automation.name })" @click="edit(automation)">{{ t('edit') }}</button>
              <button class="btn-ghost" type="button" :aria-label="t('automationDuplicateNamed', { name: automation.name })" @click="edit(automation, true)">{{ t('automationDuplicate') }}</button>
              <button class="btn-ghost text-red-700 dark:text-red-400" type="button" @click="deleting = automation.id">{{ t('automationDelete') }}</button>
            </template>
          </div>
        </li>
      </ul>

      <template v-if="runs.length">
        <h3 class="text-base font-semibold">{{ t('automationRuns') }}</h3>
        <ul class="grid grid-cols-1 divide-y divide-[var(--c-border)] rounded-md border border-[var(--c-border)]">
          <li v-for="item in runs" :key="item.id" class="grid gap-1 p-3">
            <p class="break-words">
              {{ formatDateTime(item.createdAt) }} · {{ item.automation.name }} ·
              <RouterLink class="quiet-link underline" :to="`/${item.row.path}`" @click="emit('close')">{{ item.row.title }}</RouterLink>
            </p>
            <p :class="item.status === 'failed' ? 'text-red-700 dark:text-red-400' : ''">
              {{ t(statusLabels[item.status]) }}<template v-if="item.problem && problemLabels[item.problem]">: {{ t(problemLabels[item.problem]!) }}</template>
            </p>
            <p v-if="item.error" class="break-words text-[var(--c-text-muted)]">{{ localizeServerError(item.error) ?? item.error }}</p>
          </li>
        </ul>
      </template>

      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button v-if="automations?.length" class="btn-ghost mr-auto" type="button" :disabled="busy" @click="load">{{ t('automationReload') }}</button>
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('close') }}</button>
        <button v-if="!base.locked" class="btn-primary" type="button" :disabled="!automations || automations.length >= AUTOMATION_LIMITS.perBase" @click="edit(null)">{{ t('automationNew') }}</button>
      </div>
    </div>

    <form v-else class="grid grid-cols-1 gap-4 text-sm" @submit.prevent="save">
      <h2 class="text-lg font-semibold">{{ draft.id ? t('automationEditNamed', { name: draft.name }) : t('automationNew') }}</h2>
      <FormField :label="t('name')" for-id="base-automation-name">
        <input id="base-automation-name" v-model="draft.name" class="input" required :maxlength="AUTOMATION_LIMITS.name" />
      </FormField>
      <FormField :label="t('automationWhen')" for-id="base-automation-when">
        <select id="base-automation-when" v-model="draft.when" class="input">
          <option value="row_added">{{ t('automationWhenAdded') }}</option>
          <option value="row_changed" :disabled="!watched.length">{{ t('automationWhenPropertyChanges') }}</option>
        </select>
      </FormField>
      <template v-if="draft.when === 'row_changed'">
        <FormField :label="t('baseProperty')" for-id="base-automation-property">
          <select id="base-automation-property" class="input" :value="draft.property" required @change="draft.property = text($event); draft.value = ''">
            <option v-for="property in watched" :key="property.id" :value="property.id">{{ property.name }}</option>
          </select>
        </FormField>
        <FormField v-if="watchedProperty && canMatchValue(watchedProperty)" :label="t('automationBecomes')" for-id="base-automation-value">
          <select v-if="valueChoices" id="base-automation-value" v-model="draft.value" class="input">
            <option value="">{{ t('automationAnyValue') }}</option>
            <option v-for="choice in valueChoices" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
          </select>
          <input
            v-else id="base-automation-value" v-model="draft.value" class="input" :type="watchedProperty.type === 'number' ? 'number' : 'text'" step="any"
            :placeholder="t('automationAnyValue')"
          />
        </FormField>
      </template>

      <BaseButtonSettings
        :base="base" :property="asButton" :references="references" optional :heading="t('automationThen')" :explain="t('automationActionsExplain')"
        :token-names="tokenNames" @update:model-value="keepActions"
      />
      <label class="flex items-start gap-2">
        <input v-model="draft.webhook" class="mt-1" type="checkbox" />
        <span>{{ t('automationTellWebhooks') }}<span class="block text-xs text-[var(--c-text-muted)]">{{ t('automationTellWebhooksHint') }}</span></span>
      </label>
      <label class="flex items-center gap-2"><input v-model="draft.enabled" type="checkbox" />{{ t('automationOn') }}</label>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" @click="draft = null">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="busy">{{ busy ? t('saving') : t('save') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
