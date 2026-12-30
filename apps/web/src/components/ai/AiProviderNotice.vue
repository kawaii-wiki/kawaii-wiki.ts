<script setup lang="ts">
import type { AiProviderDescription } from '@/lib/api'
import { useI18n, type MessageKey } from '@/lib/i18n'

const props = defineProps<{
  provider: AiProviderDescription
  /** The sentence that names what is sent; it takes where that goes. */
  sentence: Extract<MessageKey, 'aiSendsTo' | 'aiMeaningSendsTo' | 'aiSearchSends' | 'aiProviderNow'>
}>()
const { t } = useI18n()

const where = (): string => {
  if (props.provider.locality === 'local') return t('aiWhereLocal')
  return props.provider.host ? t('aiWhereHost', { host: props.provider.host }) : t('aiWhereOutside')
}
</script>

<template>
  <p class="break-words">
    {{ t(sentence, { where: where() }) }}
    <template v-if="provider.locality === 'cloud'">{{ t('aiProviderTerms') }}</template>
  </p>
</template>
