<script setup lang="ts">
import type { AiProviderDescription } from '@/lib/api'
import { destinationOf } from '@/lib/aiSources'
import { useI18n, type MessageKey } from '@/lib/i18n'

const props = defineProps<{
  provider: AiProviderDescription
  /** The sentence that names what is sent; it takes where that goes. */
  sentence: Extract<MessageKey, 'aiSendsTo' | 'aiAskSendsTo' | 'aiMeaningSendsTo' | 'aiSearchSends' | 'aiProviderNow'>
}>()
const { t } = useI18n()

const where = (): string => destinationOf(t, props.provider)
</script>

<template>
  <p class="break-words">
    {{ t(sentence, { where: where() }) }}
    <template v-if="provider.locality === 'cloud'">{{ t('aiProviderTerms') }}</template>
  </p>
</template>
