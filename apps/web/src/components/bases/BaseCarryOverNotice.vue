<script setup lang="ts">
/** How far a carry-over is, what came of it, and the way to take it back. */
import { computed } from 'vue'
import type { BaseState } from '@/composables/useBase'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{ state: BaseState }>()
const { t } = useI18n()

/** Only that of the Base that is shown. */
const job = computed(() => {
  const current = props.state.carryOver.current.value
  return current && current.baseId === props.state.base.value?.id ? current : null
})
const running = computed(() => job.value?.phase === 'carrying' || job.value?.phase === 'undoing')
</script>

<template>
  <div v-if="job" class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-[var(--c-border)] bg-[var(--c-surface-muted)] px-3 py-2" data-carry-notice>
    <div class="min-w-0 flex-1 basis-60" role="status">
      <template v-if="running">
        <p>{{ t(job.phase === 'carrying' ? 'baseCarrying' : 'baseCarryUndoing', { to: job.to, from: job.from }) }}</p>
        <p class="text-[var(--c-text-muted)]">{{ t('baseCarryProgress', { done: job.done, total: job.total }) }}</p>
      </template>
      <template v-else>
        <p v-if="job.written">{{ t(job.phase === 'carried' ? 'baseCarried' : 'baseCarryUndone', { count: job.written, from: job.from, to: job.to }) }}</p>
        <p v-else>{{ t(job.phase === 'carried' ? 'baseCarriedNone' : 'baseCarryUndoneNone') }}</p>
        <p v-if="job.left" class="text-red-700 dark:text-red-400">{{ t('baseCarryLeft', { count: job.left, reason: job.reason }) }}</p>
        <!-- A run that was stopped on purpose has no reason, and is not told as a failure. -->
        <p v-if="job.untried" :class="job.reason ? 'text-red-700 dark:text-red-400' : ''">
          {{ t(job.phase === 'carried' ? 'baseCarryStopped' : 'baseCarryUndoStopped', { count: job.untried }) }}
          <template v-if="!job.left && job.reason">{{ job.reason }}</template>
        </p>
        <p v-if="job.moved.length" class="text-[var(--c-text-muted)]">{{ t('baseCarryUndoUntil') }}</p>
      </template>
    </div>
    <button v-if="running" class="btn-ghost" type="button" @click="state.carryOver.stop()">{{ t('baseCarryStop') }}</button>
    <template v-else>
      <button v-if="job.phase === 'carried' && job.untried" class="btn-primary" type="button" @click="state.carryOver.resume()">{{ t('baseCarryRest', { count: job.untried }) }}</button>
      <button v-if="job.moved.length" class="btn-ghost" type="button" @click="state.carryOver.undo()">{{ t('baseCarryUndo') }}</button>
      <button class="btn-ghost" type="button" @click="state.carryOver.dismiss()">{{ t('close') }}</button>
    </template>
  </div>
</template>
