<script setup lang="ts">
import { DEFAULT_REVIEW_RULES } from '@kawaii-wiki/core'
import { computed, reactive, ref } from 'vue'
import { Api, type AdminUserView, type ReviewerView, type ReviewPolicyView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'
import Skeleton from '@/components/Skeleton.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import { useDialogs } from '@/composables/useDialogs'
import { useToast } from '@/composables/useToast'
import AdminAsyncState from './AdminAsyncState.vue'

const { t } = useI18n()
const dialogs = useDialogs()
const toast = useToast()

const emptyForm = () => ({
  id: undefined as string | undefined,
  pathPrefix: '',
  requiredApprovals: DEFAULT_REVIEW_RULES.requiredApprovals,
  separateDuties: DEFAULT_REVIEW_RULES.separateDuties,
  reviewers: [] as string[],
  validDays: '' as number | '',
  remindDays: DEFAULT_REVIEW_RULES.remindDays,
})
const form = reactive(emptyForm())
const candidates = ref<ReviewerView[]>([])
const saving = ref(false)
const formError = ref<string | null>(null)

const keyOf = ({ type, id }: Pick<ReviewerView, 'type' | 'id'>): string => `${type}:${id}`
const nameOf = (item: ReviewerView): string =>
  item.type === 'group' ? t('reviewerGroup', { name: item.name ?? item.id }) : item.name ?? t('unknown')
const asReviewer = ({ id, name }: AdminUserView): ReviewerView => ({ type: 'user', id, name })

const { data: policies, loading, error, reload } = useAsyncData<ReviewPolicyView[]>(async () => {
  const [found, users, groups] = await Promise.all([Api.adminReviewPolicies(), Api.adminUsers(), Api.adminGroups()])
  candidates.value = [
    ...groups.map(({ key, name }): ReviewerView => ({ type: 'group', id: key, name })),
    ...users.filter(({ disabledAt }) => disabledAt === null).map(asReviewer),
  ]
  return found
}, { initial: [] })

// Someone who left stays in the list of the policy until an administrator takes them out.
const choices = computed(() => {
  const known = new Set(candidates.value.map(keyOf))
  const editing = policies.value.find(({ id }) => id === form.id)
  return [...candidates.value, ...(editing?.reviewers ?? []).filter((item) => !known.has(keyOf(item)))]
})
const pathLabel = ({ pathPrefix }: ReviewPolicyView): string => (pathPrefix ? `/${pathPrefix}` : t('wholeWiki'))

function resetForm(): void {
  Object.assign(form, emptyForm())
  formError.value = null
}

function edit(policy: ReviewPolicyView): void {
  Object.assign(form, { ...policy, reviewers: policy.reviewers.map(keyOf), validDays: policy.validDays ?? '' })
  formError.value = null
}

async function save(): Promise<void> {
  saving.value = true
  formError.value = null
  try {
    await Api.adminSaveReviewPolicy({
      id: form.id,
      pathPrefix: form.pathPrefix,
      requiredApprovals: form.requiredApprovals,
      separateDuties: form.separateDuties,
      reviewers: choices.value.filter((item) => form.reviewers.includes(keyOf(item))).map(({ type, id }) => ({ type, id })),
      validDays: form.validDays === '' ? null : form.validDays,
      remindDays: form.remindDays,
    })
    toast.success(t('reviewPolicySaved'))
    resetForm()
    await reload()
  } catch (e) {
    formError.value = friendlyError(e)
  } finally {
    saving.value = false
  }
}

async function remove(policy: ReviewPolicyView): Promise<void> {
  if (!await dialogs.confirm({
    message: t('deleteReviewPolicyConfirm', { path: pathLabel(policy) }), danger: true, confirmLabel: t('deleteReviewPolicy'),
  })) return
  error.value = null
  try {
    await Api.adminDeleteReviewPolicy(policy.id)
    if (form.id === policy.id) resetForm()
    await reload()
  } catch (e) {
    error.value = friendlyError(e)
  }
}
</script>

<template>
  <section>
    <h2 class="mb-3 text-lg font-semibold">{{ t('adminReviewPolicies') }}</h2>
    <p class="mb-3 text-sm text-[var(--c-text-muted)]">{{ t('reviewPoliciesHint') }}</p>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <Skeleton v-if="loading && !policies.length" class="mb-3" :label="t('loading')" :lines="3" />
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div class="card self-start overflow-x-auto" role="region" tabindex="0" :aria-label="t('adminReviewPolicies')">
        <table class="w-full text-sm">
          <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
            <tr>
              <th class="p-3 font-medium">{{ t('policyPath') }}</th>
              <th class="p-3 font-medium">{{ t('policyRules') }}</th>
              <th class="p-3 font-medium">{{ t('reviewers') }}</th>
              <th class="p-3 font-medium">{{ t('actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!policies.length"><td class="p-3 text-[var(--c-text-muted)]" colspan="4">{{ t('noReviewPoliciesYet') }}</td></tr>
            <tr v-for="policy in policies" :key="policy.id" class="border-b border-[var(--c-border)] last:border-0">
              <td class="min-w-32 break-words p-3 font-medium">{{ pathLabel(policy) }}</td>
              <td class="p-3 text-[var(--c-text-muted)]">
                <p>{{ t('approvalsNeeded', { count: policy.requiredApprovals }) }}</p>
                <p>{{ policy.separateDuties ? t('authorsCannotApprove') : t('authorsCanApprove') }}</p>
                <p>{{ policy.validDays ? t('approvalValidDays', { count: policy.validDays }) : t('noEndDate') }}</p>
              </td>
              <td class="p-3 text-[var(--c-text-muted)]">
                {{ policy.reviewers.length ? policy.reviewers.map(nameOf).join(t('listSeparator')) : t('chosenBySubmitter') }}
              </td>
              <td class="p-3">
                <div class="flex flex-wrap gap-2">
                  <button class="btn-ghost" type="button" @click="edit(policy)">{{ t('edit') }}</button>
                  <button class="btn-danger" type="button" @click="remove(policy)">{{ t('delete') }}</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <form class="card grid gap-3 self-start p-4" @submit.prevent="save">
        <h3 class="font-semibold">{{ form.id ? t('editReviewPolicy') : t('newReviewPolicy') }}</h3>
        <FormField :label="t('policyPath')" for-id="policy-path" :hint="t('policyPathHint')">
          <input id="policy-path" v-model.trim="form.pathPrefix" class="input" placeholder="docs/private" maxlength="255" />
        </FormField>
        <FormField :label="t('requiredApprovals')" for-id="policy-approvals">
          <input id="policy-approvals" v-model.number="form.requiredApprovals" class="input" type="number" min="1" max="20" required />
        </FormField>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="form.separateDuties" class="mt-1" type="checkbox" />
          <span>{{ t('authorsCannotApprove') }}</span>
        </label>
        <fieldset class="grid min-w-0 gap-1.5">
          <legend class="mb-1.5 text-sm font-medium">{{ t('reviewers') }}</legend>
          <div class="max-h-48 overflow-y-auto rounded-md border border-[var(--c-border)] p-1">
            <label v-for="item in choices" :key="keyOf(item)" class="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-[var(--c-surface-muted)]">
              <input v-model="form.reviewers" type="checkbox" :value="keyOf(item)" />
              <span class="min-w-0 break-words">{{ nameOf(item) }}</span>
            </label>
          </div>
          <p class="text-xs text-[var(--c-text-muted)]">{{ t('policyReviewersHint') }}</p>
        </fieldset>
        <FormField :label="t('validDays')" for-id="policy-valid" :hint="t('validDaysHint')">
          <input id="policy-valid" v-model.number="form.validDays" class="input" type="number" min="1" max="3650" />
        </FormField>
        <FormField :label="t('remindDays')" for-id="policy-remind">
          <input id="policy-remind" v-model.number="form.remindDays" class="input" type="number" min="0" max="365" required />
        </FormField>
        <p v-if="formError" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ formError }}</p>
        <div class="flex flex-wrap gap-2">
          <button class="btn-primary" type="submit" :disabled="saving">{{ t('saveReviewPolicy') }}</button>
          <button v-if="form.id" class="btn-ghost" type="button" :disabled="saving" @click="resetForm">{{ t('cancel') }}</button>
        </div>
      </form>
    </div>
  </section>
</template>
