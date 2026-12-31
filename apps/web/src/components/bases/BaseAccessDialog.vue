<script setup lang="ts">
/**
 * Who sees a property: everyone who can open the page, or chosen people and groups. Whoever manages the
 * space decides; anyone else who sees the property can look up who does.
 */
import { computed, ref, watch } from 'vue'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { BaseDetail } from '@kawaii-wiki/server/contracts'
import { Api, type AccessCandidate, type PropertyAudience } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useToast } from '@/composables/useToast'
import ModalDialog from '@/components/ModalDialog.vue'

const props = defineProps<{
  open: boolean
  base: Pick<BaseDetail, 'id' | 'schemaVersion'>
  property: BaseProperty | null
}>()
const emit = defineEmits<{ close: []; changed: [base: BaseDetail]; stale: [] }>()
const { t } = useI18n()
const toast = useToast()

const audience = ref<PropertyAudience | null>(null)
const chosen = ref(false)
/** Kept while "everyone" is picked, so that going back and forth forgets nobody. */
const users = ref<string[]>([])
const groups = ref<string[]>([])
/** Those who were named when the dialog opened stand first, and stay where they are while ticking. */
const first = ref(new Set<string>())
const filter = ref('')
const loadError = ref<string | null>(null)
const error = ref<string | null>(null)
const saving = ref(false)
const confirming = ref(false)

const keyOf = ({ type, id }: Pick<AccessCandidate, 'type' | 'id'>): string => `${type}:${id}`

const load = async (): Promise<void> => {
  const property = props.property
  if (!property) return
  loadError.value = null
  audience.value = null
  try {
    const answer = await Api.bases.audience(props.base.id, property.id)
    if (props.property?.id === property.id) audience.value = answer
  } catch (cause) {
    loadError.value = friendlyError(cause)
  }
}

watch(() => [props.open, props.property?.id] as const, ([open]) => {
  if (!open) return
  const access = props.property?.config.access
  chosen.value = access !== undefined
  users.value = [...access?.users ?? []]
  groups.value = [...access?.groups ?? []]
  first.value = new Set([...groups.value.map((id) => keyOf({ type: 'group', id })), ...users.value.map((id) => keyOf({ type: 'user', id }))])
  filter.value = ''
  error.value = null
  confirming.value = false
  void load()
}, { immediate: true })
watch(chosen, () => { confirming.value = false })

const listOf = (type: AccessCandidate['type']): string[] => (type === 'user' ? users.value : groups.value)
const isChosen = ({ type, id }: AccessCandidate): boolean => listOf(type).includes(id)

/** Groups before people, and whoever is named but gone, so that they can be taken out. */
const choices = computed<AccessCandidate[]>(() => {
  const known = audience.value?.choices ?? []
  const gone = (['group', 'user'] as const).flatMap((type) => listOf(type)
    .filter((id) => !known.some((choice) => choice.type === type && choice.id === id))
    .map((id) => ({ type, id, name: t(type === 'user' ? 'baseAccessGoneUser' : 'baseAccessGoneGroup') })))
  const offered = [...known.filter((choice) => !choice.disabled || isChosen(choice)), ...gone]
  const rank = (choice: AccessCandidate): number => (first.value.has(keyOf(choice)) ? 0 : 2) + (choice.type === 'group' ? 0 : 1)
  return offered.sort((a, b) => rank(a) - rank(b))
})
const folded = (text: string): string => text.normalize('NFKC').toLowerCase()
// Who is ticked stays in sight whatever is typed: nobody is named without being seen.
const found = computed(() => choices.value.filter((choice) => isChosen(choice) || folded(choice.name).includes(folded(filter.value.trim()))))

const toggle = ({ type, id }: AccessCandidate): void => {
  const list = type === 'user' ? users : groups
  list.value = list.value.includes(id) ? list.value.filter((other) => other !== id) : [...list.value, id]
}

const names = (list: readonly string[]): string => list.join(t('listSeparator'))
const chosenNames = computed(() => names(choices.value.filter(isChosen).map(({ name }) => name)))
const everyone = computed(() => audience.value?.shows.length
  ? t('baseWhoSeesAllShown', { names: names(audience.value.shows) })
  : t('baseWhoSeesAll'))

const save = async (): Promise<void> => {
  const property = props.property
  if (!property || !audience.value?.canChange) return
  const before = property.config.access
  const next = chosen.value ? { users: users.value, groups: groups.value } : null
  if (JSON.stringify(next) === JSON.stringify(before ?? null)) return emit('close')
  // Opening to everyone shows what was kept from them, so it is asked once more.
  if (before && !next && !confirming.value) {
    confirming.value = true
    return
  }
  saving.value = true
  error.value = null
  try {
    const answer = await Api.bases.updateProperty(props.base.id, property.id, { access: next, expectedVersion: props.base.schemaVersion })
    toast.success(t(next ? 'baseAccessSavedChosen' : 'baseAccessSavedAll', { name: property.name }))
    emit('changed', answer.base)
  } catch (cause) {
    error.value = friendlyError(cause)
    emit('stale')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <ModalDialog
    :open="open" :title="t('baseAccessTitle', { name: property?.name ?? '' })"
    panel-class="card flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col p-4" @close="emit('close')"
  >
    <form class="flex min-h-0 flex-col gap-3 text-sm" @submit.prevent="save">
      <h2 class="break-words text-lg font-semibold">{{ t('baseAccessTitle', { name: property?.name ?? '' }) }}</h2>
      <div class="grid min-h-0 gap-3 overflow-y-auto">
        <div v-if="loadError" class="grid justify-items-start gap-2" role="alert">
          <p class="text-red-700 dark:text-red-400">{{ loadError }}</p>
          <button class="btn-ghost" type="button" @click="load">{{ t('retry') }}</button>
        </div>
        <p v-else-if="!audience" class="text-[var(--c-text-muted)]">{{ t('loading') }}</p>
        <template v-else>
          <p v-if="audience.shows.length">{{ t('baseAccessShows', { names: names(audience.shows) }) }}</p>

          <template v-if="audience.canChange">
            <fieldset class="grid gap-2">
              <legend class="sr-only">{{ t('baseAccessTitle', { name: property?.name ?? '' }) }}</legend>
              <label class="flex items-center gap-2"><input v-model="chosen" type="radio" name="base-access" :value="false" />{{ everyone }}</label>
              <label class="flex items-center gap-2"><input v-model="chosen" type="radio" name="base-access" :value="true" />{{ t('baseWhoSeesChosen') }}</label>
            </fieldset>
            <template v-if="chosen">
              <input v-if="choices.length > 8" v-model="filter" class="input" type="search" :aria-label="t('baseAccessFilter')" :placeholder="t('baseAccessFilter')" @keydown.enter.prevent />
              <ul class="max-h-56 overflow-y-auto rounded-md border border-[var(--c-border)] p-1" :class="choices.length > 8 ? 'h-56' : ''" :aria-label="t('baseWhoSeesChosen')">
                <li v-for="choice in found" :key="keyOf(choice)">
                  <label class="flex min-h-8 items-center gap-2 px-2">
                    <input type="checkbox" class="shrink-0" :checked="isChosen(choice)" @change="toggle(choice)" @keydown.enter.prevent="toggle(choice)" />
                    <span class="min-w-0 flex-1 break-words">{{ choice.name }}<template v-if="choice.disabled"> {{ t('baseAccessDisabled') }}</template></span>
                    <span v-if="choice.type === 'group'" class="shrink-0 text-[var(--c-text-muted)]">{{ choice.members === undefined ? t('baseAccessGroup') : t('baseAccessGroupSize', { count: choice.members }) }}</span>
                  </label>
                </li>
                <li v-if="!found.length" class="px-2 py-1 text-[var(--c-text-muted)]">{{ t('baseAccessNoMatch') }}</li>
              </ul>
              <p v-if="!users.length && !groups.length">{{ t('baseAccessNobody') }}</p>
            </template>
          </template>
          <template v-else>
            <p>{{ property?.config.access ? t('baseAccessOnly', { names: chosenNames }) : everyone }}</p>
          </template>

          <p v-if="chosen && audience.always.length" class="text-[var(--c-text-muted)]">{{ t('baseAccessAlways', { names: names(audience.always) }) }}</p>
          <p v-if="audience.shownIn.length" class="text-[var(--c-text-muted)]">{{ t('baseAccessShownIn', { names: names(audience.shownIn) }) }}</p>
          <p v-if="!audience.canChange" class="text-[var(--c-text-muted)]">{{ t('baseAccessManagersOnly') }}</p>
        </template>
      </div>

      <p v-if="confirming" class="text-amber-800 dark:text-amber-200" role="alert">{{ t('baseAccessConfirmAll', { name: property?.name ?? '' }) }}</p>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ audience && !audience.canChange ? t('close') : t('cancel') }}</button>
        <button v-if="audience?.canChange" :class="confirming ? 'btn-danger-solid' : 'btn-primary'" type="submit" :disabled="saving">
          {{ saving ? t('loading') : confirming ? t('baseAccessShowAll') : t('save') }}
        </button>
      </div>
    </form>
  </ModalDialog>
</template>
