<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { computed, ref } from 'vue'
import { Api, type AutomationRuleView } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import { useDialogs } from '@/composables/useDialogs'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { pageStatuses, statusLabel } from '@/lib/labels'

const { formatDate, t } = useI18n()
const dialogs = useDialogs()
const { data: rules, loading, error, reload: load } = useAsyncData<AutomationRuleView[]>(Api.adminAutomationRules, { initial: [] })
const triggers = [
  { value: 'page.created', label: 'triggerPageCreated' },
  { value: 'page.updated', label: 'triggerPageUpdated' },
  { value: 'page.deleted', label: 'triggerPageDeleted' },
  { value: 'page.moved', label: 'triggerPageMoved' },
  { value: 'comment.created', label: 'triggerCommentCreated' },
  { value: 'page.review_submitted', label: 'triggerReviewSubmitted' },
  { value: 'page.review_approved', label: 'triggerReviewApproved' },
  { value: 'page.review_changes_requested', label: 'triggerReviewChangesRequested' },
  { value: 'page.review_withdrawn', label: 'triggerReviewWithdrawn' },
  { value: 'page.review_revoked', label: 'triggerReviewRevoked' },
  { value: 'page.review_expiring', label: 'triggerReviewExpiring' },
  { value: 'page.review_expired', label: 'triggerReviewExpired' },
  { value: 'page.review_outdated', label: 'triggerReviewOutdated' },
  { value: 'base.row.create', label: 'triggerBaseRowCreated' },
  { value: 'base.row.update', label: 'triggerBaseRowUpdated' },
] as const satisfies ReadonlyArray<{ value: AutomationRuleView['config']['trigger']; label: MessageKey }>
const triggerLabel = (value: string): string => {
  const known = triggers.find((option) => option.value === value)
  return known ? t(known.label) : value
}
const name = ref('')
const trigger = ref<AutomationRuleView['config']['trigger']>('page.updated')
const pathPrefix = ref('')
const conditionLabel = ref('')
const conditionStatus = ref<'' | 'draft' | 'in-review' | 'verified' | 'outdated'>('')
const authorId = ref('')
const locale = ref('')
const spaceKey = ref('')
const addLabel = ref('')
const setStatus = ref<'' | 'draft' | 'in-review' | 'verified' | 'outdated'>('')
const reviewAtDate = ref('')
const clearReviewAt = ref(false)
const moveToPath = ref('')
const fireWebhookEvent = ref('')
const priority = ref(0)
const stopOnMatch = ref(false)

const hasAction = computed(() => Boolean(
  addLabel.value ||
  setStatus.value ||
  reviewAtDate.value ||
  clearReviewAt.value ||
  moveToPath.value ||
  fireWebhookEvent.value,
))

function reviewAtAction(): number | null | undefined {
  if (clearReviewAt.value) return null
  if (!reviewAtDate.value) return undefined
  const value = new Date(`${reviewAtDate.value}T00:00:00`).getTime()
  return Number.isFinite(value) ? value : undefined
}

function resetForm(): void {
  name.value = ''
  trigger.value = 'page.updated'
  pathPrefix.value = ''
  conditionLabel.value = ''
  conditionStatus.value = ''
  authorId.value = ''
  locale.value = ''
  spaceKey.value = ''
  addLabel.value = ''
  setStatus.value = ''
  reviewAtDate.value = ''
  clearReviewAt.value = false
  moveToPath.value = ''
  fireWebhookEvent.value = ''
  priority.value = 0
  stopOnMatch.value = false
}

async function createRule(): Promise<void> {
  error.value = null
  try {
    const rule = await Api.adminCreateAutomationRule({
      name: name.value || undefined,
      type: 'event-rule',
      enabled: true,
      priority: priority.value,
      stopOnMatch: stopOnMatch.value,
      config: {
        trigger: trigger.value,
        conditions: {
          ...(pathPrefix.value ? { pathPrefix: pathPrefix.value } : {}),
          ...(conditionLabel.value ? { label: conditionLabel.value } : {}),
          ...(conditionStatus.value ? { status: conditionStatus.value } : {}),
          ...(authorId.value ? { authorId: authorId.value } : {}),
          ...(locale.value ? { locale: locale.value } : {}),
          ...(spaceKey.value ? { spaceKey: spaceKey.value } : {}),
        },
        actions: {
          ...(addLabel.value ? { addLabel: addLabel.value } : {}),
          ...(setStatus.value ? { setStatus: setStatus.value } : {}),
          ...(reviewAtAction() !== undefined ? { setReviewAt: reviewAtAction() } : {}),
          ...(moveToPath.value ? { moveToPath: moveToPath.value } : {}),
          ...(fireWebhookEvent.value ? { fireWebhookEvent: fireWebhookEvent.value } : {}),
        },
      },
    })
    rules.value = [...rules.value, rule]
    resetForm()
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function deleteRule(rule: AutomationRuleView): Promise<void> {
  if (!await dialogs.confirm({ message: t('deleteAutomationRuleConfirm', { name: rule.name }), danger: true, confirmLabel: t('deleteRule') })) return
  error.value = null
  try {
    await Api.adminDeleteAutomationRule(rule.id)
    rules.value = rules.value.filter((item) => item.id !== rule.id)
  } catch (e) {
    error.value = friendlyError(e)
  }
}

function describeConditions(rule: AutomationRuleView): string {
  const c = rule.config.conditions
  return [
    triggerLabel(rule.config.trigger),
    c.pathPrefix ? `/${c.pathPrefix}` : '',
    c.label ? t('ruleLabel', { value: c.label }) : '',
    c.status ? t('ruleStatus', { value: statusLabel(c.status) }) : '',
    c.authorId ? t('ruleAuthor', { value: c.authorId }) : '',
    c.locale ? t('ruleLocale', { value: c.locale }) : '',
    c.spaceKey ? t('ruleSpace', { value: c.spaceKey }) : '',
  ].filter(Boolean).join(' · ')
}

function describeActions(rule: AutomationRuleView): string {
  const a = rule.config.actions
  return [
    a.addLabel ? t('ruleAddLabel', { value: a.addLabel }) : '',
    a.setStatus ? t('ruleSetStatus', { value: statusLabel(a.setStatus) }) : '',
    'setReviewAt' in a ? (a.setReviewAt ? t('ruleReviewDate', { value: formatDate(a.setReviewAt) }) : t('clearReviewDate')) : '',
    a.moveToPath ? t('ruleMoveUnder', { path: a.moveToPath }) : '',
    a.fireWebhookEvent ? t('ruleWebhook', { value: a.fireWebhookEvent }) : '',
  ].filter(Boolean).join(' · ')
}

</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('automationRules') }}</h2>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400 mb-3">{{ error }}</p>
    <Skeleton v-if="loading" class="mb-3" :label="t('loadingAutomationRules')" :lines="3" />
    <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_24rem] gap-4">
      <div class="card overflow-hidden">
        <table class="w-full text-sm">
          <thead class="text-left text-[var(--c-text-muted)] border-b border-[var(--c-border)]">
            <tr><th class="p-3 font-medium">{{ t('rule') }}</th><th class="p-3 font-medium">{{ t('automationEffect') }}</th><th class="p-3 font-medium w-24">{{ t('actions') }}</th></tr>
          </thead>
          <tbody>
            <tr v-if="!rules.length"><td class="p-3 text-[var(--c-text-muted)]" colspan="3">{{ t('noAutomationRulesYet') }}</td></tr>
            <tr v-for="rule in rules" :key="rule.id" class="border-b border-[var(--c-border)] last:border-0">
              <td class="p-3">
                <div class="font-medium">{{ rule.name }}</div>
                <div class="text-xs text-[var(--c-text-muted)]">{{ describeConditions(rule) }}</div>
                <div class="text-xs text-[var(--c-text-muted)]">{{ t('priorityValue', { value: rule.priority }) }}{{ rule.stopOnMatch ? ` · ${t('stopOnMatchShort')}` : '' }}</div>
              </td>
              <td class="p-3 text-[var(--c-text-muted)]">{{ describeActions(rule) }}</td>
              <td class="p-3"><button class="btn-danger" type="button" @click="deleteRule(rule)">{{ t('delete') }}</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <form class="card p-4 space-y-3" @submit.prevent="createRule">
        <input v-model="name" class="input" :placeholder="t('ruleName')" :aria-label="t('ruleName')" />
        <select v-model="trigger" class="input" :aria-label="t('trigger')">
          <option v-for="option in triggers" :key="option.value" :value="option.value">{{ t(option.label) }}</option>
        </select>
        <div class="grid grid-cols-2 gap-2">
          <input v-model.number="priority" class="input" type="number" :placeholder="t('priority')" :aria-label="t('priority')" />
          <label class="flex items-center gap-2 text-sm">
            <input v-model="stopOnMatch" type="checkbox" />
            <span>{{ t('stopOnMatch') }}</span>
          </label>
        </div>
        <div class="space-y-2">
          <div class="text-xs font-semibold uppercase tracking-wide text-[var(--c-text-muted)]">{{ t('conditions') }}</div>
          <input v-model="pathPrefix" class="input" :placeholder="t('conditionPathPlaceholder')" :aria-label="t('conditionPath')" />
          <input v-model="conditionLabel" class="input" :placeholder="t('existingLabel')" :aria-label="t('conditionLabel')" />
          <select v-model="conditionStatus" class="input" :aria-label="t('conditionStatus')"><option value="">{{ t('anyStatus') }}</option><option v-for="option in pageStatuses" :key="option" :value="option">{{ statusLabel(option) }}</option></select>
          <input v-model="authorId" class="input" :placeholder="t('authorOrUserId')" :aria-label="t('authorOrUserId')" />
          <div class="grid grid-cols-2 gap-2">
            <input v-model="locale" class="input" :placeholder="t('locale')" :aria-label="t('conditionLocale')" />
            <input v-model="spaceKey" class="input" :placeholder="t('spaceFilter')" :aria-label="t('conditionSpace')" />
          </div>
        </div>
        <div class="space-y-2">
          <div class="text-xs font-semibold uppercase tracking-wide text-[var(--c-text-muted)]">{{ t('automationActions') }}</div>
          <input v-model="addLabel" class="input" :placeholder="t('labelToAdd')" :aria-label="t('labelToAdd')" />
          <select v-model="setStatus" class="input" :aria-label="t('statusToSet')"><option value="">{{ t('leaveStatus') }}</option><option v-for="option in pageStatuses" :key="option" :value="option">{{ statusLabel(option) }}</option></select>
          <input v-model="reviewAtDate" class="input" type="date" :disabled="clearReviewAt" :aria-label="t('reviewDateToSet')" />
          <label class="flex items-center gap-2 text-sm">
            <input v-model="clearReviewAt" type="checkbox" />
            <span>{{ t('clearReviewDate') }}</span>
          </label>
          <input v-model="moveToPath" class="input" :placeholder="t('moveUnderPath')" :aria-label="t('moveUnderPath')" />
          <input v-model="fireWebhookEvent" class="input" :placeholder="t('webhookEventToFire')" :aria-label="t('webhookEventToFire')" />
        </div>
        <button class="btn-primary" type="submit" :disabled="!hasAction">{{ t('createRule') }}</button>
      </form>
    </div>
  </section>
</template>
