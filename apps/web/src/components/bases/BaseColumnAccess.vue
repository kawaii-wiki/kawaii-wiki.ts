<script setup lang="ts">
/** Who may see a column: everyone who may see the row, or chosen people and groups. */
import { computed, ref, watch } from 'vue'
import type { PropertyAccess } from '@kawaii-wiki/core'
import { Api, type AccessCandidate } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'

const props = defineProps<{
  baseId: string
  /** `null`: everyone. */
  modelValue: PropertyAccess | null
}>()
const emit = defineEmits<{ 'update:modelValue': [value: PropertyAccess | null] }>()
const { t } = useI18n()

const candidates = ref<AccessCandidate[] | null>(null)
const filter = ref('')
const error = ref<string | null>(null)

const load = async (): Promise<void> => {
  if (candidates.value) return
  error.value = null
  try {
    candidates.value = await Api.bases.accessCandidates(props.baseId)
  } catch (cause) {
    error.value = friendlyError(cause)
  }
}
watch(() => props.modelValue !== null, (chosen) => { if (chosen) void load() }, { immediate: true })

const listOf = (type: AccessCandidate['type']): readonly string[] =>
  (type === 'user' ? props.modelValue?.users : props.modelValue?.groups) ?? []
const isChosen = ({ type, id }: AccessCandidate): boolean => listOf(type).includes(id)

/** Groups before people, and whoever is named but gone, so that they can be taken out. */
const choices = computed<AccessCandidate[]>(() => {
  if (!candidates.value) return []
  const gone = (['group', 'user'] as const).flatMap((type) => listOf(type)
    .filter((id) => !candidates.value!.some((candidate) => candidate.type === type && candidate.id === id))
    .map((id) => ({ type, id, name: t(type === 'user' ? 'baseAccessGoneUser' : 'baseAccessGoneGroup') })))
  const offered = [...candidates.value.filter((candidate) => !candidate.disabled || isChosen(candidate)), ...gone]
  return [...offered.filter(({ type }) => type === 'group'), ...offered.filter(({ type }) => type === 'user')]
})
const folded = (text: string): string => text.normalize('NFKC').toLowerCase()
const found = computed(() => choices.value.filter(({ name }) => folded(name).includes(folded(filter.value.trim()))))

/** The person who limits a column starts out on the list: without them, they would lose it. */
const choose = (chosen: boolean): void => {
  const me = chosen ? useAuth().user : null
  emit('update:modelValue', chosen ? { users: me ? [me.id] : [], groups: [] } : null)
}

const toggle = ({ type, id }: AccessCandidate): void => {
  const list = listOf(type)
  const next = list.includes(id) ? list.filter((other) => other !== id) : [...list, id]
  emit('update:modelValue', { users: listOf('user'), groups: listOf('group'), [type === 'user' ? 'users' : 'groups']: next })
}
</script>

<template>
  <fieldset class="grid gap-2 text-sm">
    <legend class="mb-1.5 font-medium">{{ t('baseWhoSees') }}</legend>
    <label class="flex items-center gap-2"><input type="radio" name="base-column-access" :checked="modelValue === null" @change="choose(false)" />{{ t('baseWhoSeesAll') }}</label>
    <label class="flex items-center gap-2"><input type="radio" name="base-column-access" :checked="modelValue !== null" @change="choose(true)" />{{ t('baseWhoSeesChosen') }}</label>
    <template v-if="modelValue !== null">
      <p class="text-[var(--c-text-muted)]">{{ t('baseWhoSeesExplain') }}</p>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <p v-else-if="!candidates" class="text-[var(--c-text-muted)]">{{ t('loading') }}</p>
      <template v-else>
        <input v-if="choices.length > 8" v-model="filter" class="input" type="search" :aria-label="t('baseAccessFilter')" :placeholder="t('baseAccessFilter')" @keydown.enter.prevent />
        <ul class="max-h-56 overflow-y-auto rounded-md border border-[var(--c-border)] p-1" :aria-label="t('baseWhoSeesChosen')">
          <li v-for="choice in found" :key="`${choice.type}:${choice.id}`">
            <label class="flex min-h-8 items-center gap-2 px-2">
              <input type="checkbox" class="shrink-0" :checked="isChosen(choice)" @change="toggle(choice)" />
              <span class="min-w-0 flex-1 break-words">{{ choice.name }}</span>
              <span v-if="choice.type === 'group'" class="shrink-0 text-[var(--c-text-muted)]">{{ t('baseAccessGroup') }}</span>
            </label>
          </li>
          <li v-if="!found.length" class="px-2 py-1 text-[var(--c-text-muted)]">{{ t('baseAccessNoMatch') }}</li>
        </ul>
      </template>
    </template>
  </fieldset>
</template>
