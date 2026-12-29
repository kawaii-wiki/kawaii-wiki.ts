<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type PageRuleView } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import { useDialogs } from '@/composables/useDialogs'
import { useI18n, type MessageKey } from '@/lib/i18n'

const { t } = useI18n()
const dialogs = useDialogs()
const subjectTypes = { group: 'group', user: 'user', anonymous: 'anonymous' } as const satisfies Record<PageRuleView['subjectType'], MessageKey>
const actions: Partial<Record<PageRuleView['action'], MessageKey>> = {
  'page:read': 'permissionRead',
  'page:create': 'permissionCreate',
  'page:update': 'permissionUpdate',
  'page:delete': 'permissionDelete',
  'page:move': 'permissionMove',
  'page:review': 'permissionReview',
}
const effects = { allow: 'effectAllow', deny: 'effectDeny' } as const satisfies Record<PageRuleView['effect'], MessageKey>
const matchers = { prefix: 'matcherPrefix', exact: 'matcherExact', suffix: 'matcherSuffix', regex: 'matcherRegex' } as const satisfies Record<PageRuleView['matcher'], MessageKey>
const ruleSummary = (rule: PageRuleView): string => {
  const actionKey = actions[rule.action]
  return t('pageRuleSummary', {
    effect: t(effects[rule.effect]),
    action: actionKey ? t(actionKey) : rule.action,
    matcher: t(matchers[rule.matcher]),
    pattern: rule.pattern,
  })
}

const pageRules = ref<PageRuleView[]>([])
const subjectType = ref<PageRuleView['subjectType']>('group')
const subjectId = ref('viewers')
const action = ref<PageRuleView['action']>('page:read')
const effect = ref<PageRuleView['effect']>('allow')
const matcher = ref<PageRuleView['matcher']>('prefix')
const pattern = ref('')

const { loading, error, reload: load } = useAsyncData(async () => {
  pageRules.value = await Api.adminPageRules()
})

async function createPageRule(): Promise<void> {
  error.value = null
  try {
    const rule = await Api.adminCreatePageRule({
      subjectType: subjectType.value,
      subjectId: subjectType.value === 'anonymous' ? null : subjectId.value,
      action: action.value,
      effect: effect.value,
      matcher: matcher.value,
      pattern: pattern.value,
    })
    pageRules.value = [...pageRules.value, rule]
    pattern.value = ''
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function deletePageRule(rule: PageRuleView): Promise<void> {
  if (!await dialogs.confirm({ message: t('deletePageRuleConfirm', { rule: ruleSummary(rule) }), danger: true, confirmLabel: t('deleteRule') })) return
  error.value = null
  try {
    await Api.adminDeletePageRule(rule.id)
    pageRules.value = pageRules.value.filter((item) => item.id !== rule.id)
  } catch (e) {
    error.value = friendlyError(e)
  }
}

</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('adminPageRules') }}</h2>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400 mb-3">{{ error }}</p>
    <Skeleton v-if="loading" class="mb-3" :label="t('loadingPageRules')" :lines="3" />
    <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_22rem] gap-4">
      <div class="card overflow-hidden">
        <table class="w-full text-sm">
          <thead class="text-left text-[var(--c-text-muted)] border-b border-gray-200 dark:border-gray-800">
            <tr><th class="p-3 font-medium">{{ t('subject') }}</th><th class="p-3 font-medium">{{ t('rule') }}</th><th class="p-3 font-medium w-24">{{ t('actions') }}</th></tr>
          </thead>
          <tbody>
            <tr v-if="!pageRules.length"><td class="p-3 text-[var(--c-text-muted)]" colspan="3">{{ t('noPageRulesYet') }}</td></tr>
            <tr v-for="rule in pageRules" :key="rule.id" class="border-b border-gray-100 dark:border-gray-800/60 last:border-0">
              <td class="p-3"><div class="font-medium">{{ t(subjectTypes[rule.subjectType]) }}</div><div v-if="rule.subjectId" class="text-xs font-mono text-[var(--c-text-muted)]">{{ rule.subjectId }}</div></td>
              <td class="p-3 text-[var(--c-text-muted)]">{{ ruleSummary(rule) }}</td>
              <td class="p-3"><button class="btn-danger" type="button" @click="deletePageRule(rule)">{{ t('delete') }}</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <form class="card p-4 space-y-2" @submit.prevent="createPageRule">
        <select v-model="subjectType" class="input" :aria-label="t('subjectType')"><option v-for="(key, value) in subjectTypes" :key="value" :value="value">{{ t(key) }}</option></select>
        <input v-if="subjectType !== 'anonymous'" v-model="subjectId" class="input" :placeholder="t('subjectIdPlaceholder')" :aria-label="t('subjectId')" />
        <select v-model="action" class="input" :aria-label="t('permissionAction')"><option v-for="(key, value) in actions" :key="value" :value="value">{{ key ? t(key) : value }}</option></select>
        <select v-model="effect" class="input" :aria-label="t('permissionEffect')"><option v-for="(key, value) in effects" :key="value" :value="value">{{ t(key) }}</option></select>
        <select v-model="matcher" class="input" :aria-label="t('pathMatcher')"><option v-for="(key, value) in matchers" :key="value" :value="value">{{ t(key) }}</option></select>
        <input v-model="pattern" class="input" placeholder="docs/private" :aria-label="t('pathPattern')" />
        <button class="btn-primary" type="submit" :disabled="!pattern">{{ t('createRule') }}</button>
      </form>
    </div>
  </section>
</template>
