<script setup lang="ts">
import { onMounted } from 'vue'
import { useRouter } from 'vue-router'
import PageTemplatesPanel from '@/components/PageTemplatesPanel.vue'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'

const { t } = useI18n()
const auth = useAuth()
const router = useRouter()

onMounted(() => {
  if (!auth.canEdit) router.replace('/')
})
</script>

<template>
  <div class="space-y-4">
    <h1 class="page-title">{{ t('pageTemplates') }}</h1>
    <PageTemplatesPanel />
  </div>
</template>
