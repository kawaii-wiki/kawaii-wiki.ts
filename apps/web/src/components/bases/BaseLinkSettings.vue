<script setup lang="ts">
/** The settings of a relation, or of a rollup over one. */
import { computed, ref, shallowRef, watch } from 'vue'
import { type BaseProperty, type FormulaType, type RelationRole, type RollupFunction, RELATION_ROLES, formulaTypeOf, rollupsFor } from '@kawaii-wiki/core'
import { Api, type BaseDetail, type BaseSummary } from '@/lib/api'
import { rollupLabels, titleProperty } from '@/lib/bases'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'

const props = defineProps<{
  base: BaseDetail
  /** `null` adds a new one. */
  property: BaseProperty | null
  type: 'relation' | 'rollup'
}>()
/** The settings as the server takes them. */
const emit = defineEmits<{ 'update:modelValue': [config: Record<string, unknown>] }>()
const { t } = useI18n()
const error = ref<string | null>(null)

// ── Relation ─────────────────────────────────────────────────────────────────
const bases = ref<BaseSummary[]>([])
const linked = ref(props.property?.config.relation?.base ?? '')
const linkedName = ref('')
const twoWay = ref(true)
const inverseName = ref('')
const multiple = ref(props.property?.config.multiple !== false)
/** Sub-items and dependencies are two-way relations of a Base with itself. */
const role = ref<RelationRole | ''>(props.property?.config.relation?.role ?? '')
const roleLabels = { subitems: 'baseUseSubitems', dependencies: 'baseUseDependencies' } as const
const inverseDefaults = { subitems: 'baseSubItems', dependencies: 'baseBlocking' } as const
const rolesUsed = computed(() => new Set(props.base.properties.map(({ config }) => config.relation?.role)))
const canHaveRole = computed(() => !props.property && linked.value === props.base.id)
watch(canHaveRole, (can) => { if (!can && !props.property) role.value = '' })

// ── Rollup ───────────────────────────────────────────────────────────────────
const relations = computed(() => props.base.properties.filter(({ type }) => type === 'relation'))
const through = ref(props.property?.config.rollup?.relation ?? relations.value[0]?.id ?? '')
const target = ref(props.property?.config.rollup?.target ?? 'title')
const calculation = ref<RollupFunction>(props.property?.config.rollup?.function ?? 'original')
// Replaced as a whole; looking into the settings of each property is too deep for the types.
const targets = shallowRef<{ property: BaseProperty; type: FormulaType }[]>([])
const calculations = computed(() => {
  const found = targets.value.find(({ property }) => property.id === target.value)
  return found ? rollupsFor(found.type) : []
})
watch(calculations, (next) => { if (next.length && !next.includes(calculation.value)) calculation.value = next[0]! })

const loadTargets = async (): Promise<void> => {
  const relation = relations.value.find(({ id }) => id === through.value)?.config.relation
  targets.value = []
  if (!relation) return
  const wanted = through.value
  try {
    const other = await Api.bases.get(relation.base)
    if (through.value !== wanted) return
    targets.value = [titleProperty(), ...other.properties].flatMap((property) => {
      const type = property.id === 'title' ? 'text' : formulaTypeOf(property)
      return type && property.id !== props.property?.id ? [{ property, type }] : []
    })
    if (!targets.value.some(({ property }) => property.id === target.value)) target.value = 'title'
    error.value = null
  } catch (cause) {
    if (through.value === wanted) error.value = friendlyError(cause)
  }
}

const loadBases = async (): Promise<void> => {
  try {
    if (!props.property) bases.value = (await Api.bases.list()).filter(({ lifecycle }) => lifecycle === 'active')
    else linkedName.value = (await Api.bases.get(linked.value)).name
  } catch (cause) {
    // A Base that the editor may not see keeps its name to itself.
    if (props.property) linkedName.value = t('baseHiddenBase')
    else error.value = friendlyError(cause)
  }
}

if (props.type === 'relation') void loadBases()
else watch(through, () => void loadTargets(), { immediate: true })

const config = computed<Record<string, unknown>>(() => {
  if (props.type === 'rollup') return { rollup: { relation: through.value, target: target.value, function: calculation.value } }
  if (props.property) return { relation: { base: linked.value }, multiple: multiple.value }
  if (role.value) {
    const relation = { base: linked.value, twoWay: true, role: role.value, inverseName: inverseName.value.trim() || t(inverseDefaults[role.value]) }
    return { relation, multiple: role.value === 'dependencies' }
  }
  const relation = { base: linked.value, twoWay: twoWay.value, ...(twoWay.value && inverseName.value.trim() ? { inverseName: inverseName.value.trim() } : {}) }
  return { relation, multiple: multiple.value }
})
watch(config, (next) => emit('update:modelValue', next), { immediate: true })
</script>

<template>
  <template v-if="type === 'relation'">
    <p v-if="property" class="text-sm">{{ t('baseLinkedBase', { name: linkedName }) }}</p>
    <template v-else>
      <FormField :label="t('baseRelatedBase')" for-id="base-property-relation">
        <select id="base-property-relation" v-model="linked" class="input" required>
          <option value="" disabled>{{ t('baseChooseBase') }}</option>
          <option v-for="item in bases" :key="item.id" :value="item.id">{{ item.name }} (/{{ item.page.path }})</option>
        </select>
      </FormField>
      <FormField v-if="canHaveRole" :label="t('baseUseAs')" :hint="role ? t(role === 'subitems' ? 'baseUseSubitemsHint' : 'baseUseDependenciesHint') : undefined" for-id="base-property-role">
        <select id="base-property-role" v-model="role" class="input">
          <option value="">{{ t('baseUseLink') }}</option>
          <option v-for="item in RELATION_ROLES" :key="item" :value="item" :disabled="rolesUsed.has(item)">{{ t(roleLabels[item]) }}</option>
        </select>
      </FormField>
      <label v-if="!role" class="flex items-center gap-2 text-sm"><input v-model="twoWay" type="checkbox" />{{ t('baseTwoWay') }}</label>
      <FormField v-if="twoWay || role" :label="t('baseInverseName')" for-id="base-property-inverse">
        <input id="base-property-inverse" v-model="inverseName" class="input" :placeholder="role ? t(inverseDefaults[role]) : base.name" maxlength="100" />
      </FormField>
    </template>
    <p v-if="property?.config.relation?.inverse || property?.config.relation?.inverseOf" class="text-sm text-[var(--c-text-muted)]">{{ t('baseTwoWayNote') }}</p>
    <p v-if="property?.config.relation?.role" class="text-sm text-[var(--c-text-muted)]">{{ t(roleLabels[property.config.relation.role]) }}</p>
    <label v-else-if="!role" class="flex items-center gap-2 text-sm"><input v-model="multiple" type="checkbox" />{{ t('baseAllowSeveral') }}</label>
  </template>
  <p v-else-if="!relations.length" class="text-sm text-[var(--c-text-muted)]">{{ t('baseRollupNeedsRelation') }}</p>
  <template v-else>
    <FormField :label="t('baseRollupRelation')" for-id="base-property-through">
      <select id="base-property-through" v-model="through" class="input" required>
        <option v-for="relation in relations" :key="relation.id" :value="relation.id">{{ relation.name }}</option>
      </select>
    </FormField>
    <FormField :label="t('baseRollupTarget')" for-id="base-property-target">
      <select id="base-property-target" v-model="target" class="input" required>
        <option v-for="item in targets" :key="item.property.id" :value="item.property.id">{{ item.property.name }}</option>
      </select>
    </FormField>
    <FormField :label="t('baseRollupFunction')" for-id="base-property-calculation">
      <select id="base-property-calculation" v-model="calculation" class="input" required>
        <option v-for="name in calculations" :key="name" :value="name">{{ t(rollupLabels[name]) }}</option>
      </select>
    </FormField>
  </template>
  <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
</template>
