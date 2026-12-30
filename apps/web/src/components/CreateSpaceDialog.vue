<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { slugifySegment, type SpaceAccess } from '@kawaii-wiki/core'
import { Api, type SpaceView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import SpaceAccessField from '@/components/SpaceAccessField.vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; created: [space: SpaceView] }>()

const { t } = useI18n()
const name = ref('')
const chosenKey = ref('')
const description = ref('')
const access = ref<SpaceAccess>('site')
const busy = ref(false)
const error = ref<string | null>(null)
const key = computed(() => slugifySegment(chosenKey.value || name.value))

watch(() => props.open, (open) => {
  if (!open) return
  name.value = ''
  chosenKey.value = ''
  description.value = ''
  access.value = 'site'
  error.value = null
})

function close(): void {
  if (!busy.value) emit('close')
}

async function create(): Promise<void> {
  if (busy.value || !key.value) return
  busy.value = true
  error.value = null
  try {
    const space = await Api.createSpace({ name: name.value, key: key.value, description: description.value, access: access.value })
    emit('created', space)
    emit('close')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ModalDialog :open="open" :title="t('createSpace')" panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4" @close="close">
    <form class="grid gap-4" @submit.prevent="create">
      <h2 class="text-lg font-semibold">{{ t('createSpace') }}</h2>
      <FormField :label="t('spaceName')" for-id="space-name">
        <input id="space-name" v-model="name" class="input" maxlength="80" required />
      </FormField>
      <FormField :label="t('spaceKey')" for-id="space-key" :hint="key ? t('spaceKeyHint', { path: key }) : t('spaceKeyRule')">
        <input id="space-key" v-model="chosenKey" class="input font-mono" maxlength="80" :placeholder="slugifySegment(name)" />
      </FormField>
      <FormField :label="t('description')" for-id="space-description">
        <textarea id="space-description" v-model="description" class="input" rows="2" maxlength="500"></textarea>
      </FormField>
      <SpaceAccessField v-model="access" />
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" :disabled="busy" @click="close">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="busy || !key">{{ t('createSpace') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
