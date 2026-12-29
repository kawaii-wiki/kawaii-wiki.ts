<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{
  /** Name of the key the secret belongs to. */
  name: string
  secret: string
}>()

const { t } = useI18n()
const message = ref<string | null>(null)
const field = ref<HTMLInputElement | null>(null)

// It is shown once, so bring it into view, ready to copy by hand.
onMounted(() => {
  field.value?.focus()
  field.value?.select()
})

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.secret)
    message.value = t('secretCopied')
  } catch {
    message.value = t('secretCopyManually')
  }
}
</script>

<template>
  <div class="rounded-md border border-emerald-200 bg-emerald-50 p-3 space-y-2 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
    <div class="text-sm font-medium" role="status">{{ t('apiKeySecret', { name }) }}</div>
    <div class="flex flex-col sm:flex-row gap-2">
      <input ref="field" class="input scroll-mt-24 font-mono text-xs text-[var(--c-text)]" :value="secret" :aria-label="t('issuedApiKeySecret')" readonly />
      <button class="btn-ghost shrink-0 justify-center" type="button" @click="copy">{{ t('copy') }}</button>
    </div>
    <p class="text-xs">{{ t('secretShownOnce') }}</p>
    <p v-if="message" class="text-sm" role="status">{{ message }}</p>
  </div>
</template>
