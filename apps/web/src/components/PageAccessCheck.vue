<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Api, type AccessCheck, type RestrictionSubjectView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { roleLabel, spaceRoleLabel } from '@/lib/labels'
import FormField from '@/components/FormField.vue'

const props = defineProps<{ path: string; people: RestrictionSubjectView[] }>()

const { t } = useI18n()
const VISITOR = ''
const userId = ref(VISITOR)
// Not a <details>: the dialog around it has to keep the focus inside, and counts controls that a closed one hides.
const open = ref(false)
const check = ref<AccessCheck | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)

const ACTIONS: ReadonlyArray<[keyof AccessCheck['actions'], MessageKey]> = [
  ['read', 'permissionRead'],
  ['update', 'permissionUpdate'],
  ['delete', 'permissionDelete'],
  ['move', 'permissionMove'],
  ['comment', 'permissionComment'],
  ['upload', 'permissionUpload'],
  ['restrict', 'permissionRestrict'],
]

const reasons = computed(() => {
  const found = check.value
  if (!found) return []
  const { basis, person } = found
  if (!basis) return []
  return [
    ...(person && !person.active ? [t('accessDeactivated')] : []),
    t('accessSiteRole', { role: roleLabel(basis.siteRole) }),
    basis.spaceRole ? t('accessSpaceRole', { role: spaceRoleLabel(basis.spaceRole) }) : t('accessNoSpaceRole'),
    ...(basis.space.access === 'members' ? [t('accessSpaceClosed')] : []),
    ...(basis.space.state !== 'active' ? [t('accessSpaceReadOnly')] : []),
    ...(basis.passesRestrictions && basis.restrictions.length ? [t('accessPasses')] : []),
    ...basis.restrictions.map(({ path, role }) =>
      t('accessRestrictedAt', { path, role: role ? spaceRoleLabel(role) : t('accessNotListed') })),
    ...basis.pageRules.map((rule) => t('accessRule', { rule: `${rule.effect} ${rule.action} ${rule.matcher} ${rule.pattern}` })),
    ...(basis.deniedByGrant.length ? [t('accessDeniedByGrant', { actions: basis.deniedByGrant.join(', ') })] : []),
  ]
})

// The button stays enabled while it waits: a disabled one would drop the focus out of the dialog.
async function run(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  check.value = null
  try {
    check.value = await Api.explainPageAccess(props.path, userId.value || null)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

watch(userId, () => {
  check.value = null
})
</script>

<template>
  <section class="grid gap-3 border-t border-[var(--c-border)] pt-3 text-sm">
    <button class="btn-ghost justify-self-start" type="button" :aria-expanded="open" @click="open = !open">{{ t('accessCheck') }}</button>
    <div v-if="open" class="grid gap-3">
      <form class="flex flex-wrap items-end gap-2" @submit.prevent="run">
        <FormField class="min-w-0 flex-[1_1_12rem]" :label="t('person')" for-id="page-access-check">
          <select id="page-access-check" v-model="userId" class="input">
            <option :value="VISITOR">{{ t('accessVisitor') }}</option>
            <option v-for="choice in people" :key="choice.subjectId ?? ''" :value="choice.subjectId">{{ choice.name }}</option>
          </select>
        </FormField>
        <button class="btn-ghost min-h-10" type="submit" :aria-busy="busy">{{ t('accessCheckRun') }}</button>
      </form>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div v-if="check" class="grid gap-3" aria-live="polite">
        <table class="w-full text-left">
          <thead>
            <tr class="border-b border-[var(--c-border)]">
              <th class="py-1 pr-4 font-medium" scope="col">{{ t('accessAction') }}</th>
              <th class="py-1 font-medium" scope="col">{{ t('accessResult') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="[action, label] in ACTIONS" :key="action" class="border-b border-[var(--c-border)]">
              <th class="py-1 pr-4 font-normal" scope="row">{{ t(label) }}</th>
              <td class="py-1" :class="check.actions[action] ? 'font-medium' : 'text-[var(--c-text-muted)]'">
                {{ t(check.actions[action] ? 'accessAllowed' : 'accessNotAllowed') }}
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="reasons.length">
          <h4 class="font-semibold">{{ t('accessReasons') }}</h4>
          <ul class="mt-1 grid list-disc gap-1 pl-5">
            <li v-for="reason in reasons" :key="reason" class="break-words">{{ reason }}</li>
          </ul>
        </div>
        <div v-if="check.publicLinks.length">
          <p>{{ t('accessPublicLinks') }}</p>
          <ul class="mt-1 list-disc pl-5">
            <li v-for="at in check.publicLinks" :key="at" class="break-all font-mono">/{{ at }}</li>
          </ul>
        </div>
      </div>
    </div>
  </section>
</template>
