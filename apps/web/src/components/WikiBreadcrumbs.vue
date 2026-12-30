<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '@/lib/i18n'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'

const props = defineProps<{
  path: string
  homePath?: string
  currentIcon?: string
}>()
const { t } = useI18n()
const pages = usePages()
const spaces = useSpaces()

interface Crumb {
  readonly label: string
  readonly path: string
  readonly to: string
}

/** A space that somebody set up goes by its name, and by its own page when no page has its address. */
const spaceCrumb = (crumb: Crumb): Crumb => {
  const space = spaces.at(crumb.path)
  if (!space || space.createdAt === null) return crumb
  const hasPage = props.path === crumb.path || pages.list.some(({ path }) => path === crumb.path)
  return { ...crumb, label: space.name, to: hasPage ? crumb.to : `/_spaces/${space.key}` }
}

const crumbs = computed(() => {
  const segments = props.path.split('/').filter(Boolean)
  return segments.map((label, index) => ({
    label,
    path: segments.slice(0, index + 1).join('/'),
    to: `/${segments.slice(0, index + 1).join('/')}`,
  })).map((crumb, index) => index === 0 ? spaceCrumb(crumb) : crumb)
})
</script>

<template>
  <nav class="flex items-center gap-1.5 text-sm text-[var(--c-text-muted)] min-w-0" :aria-label="t('breadcrumb')">
    <RouterLink :to="'/' + (props.homePath || 'home')" class="hover:text-[var(--c-text)] shrink-0">{{ t('home') }}</RouterLink>
    <template v-for="crumb in crumbs" :key="crumb.path">
      <span class="text-[var(--c-text)]" aria-hidden="true">/</span>
      <RouterLink
        :to="crumb.to"
        class="inline-flex min-w-0 items-center gap-1 truncate hover:text-[var(--c-text)]"
      >
        <span v-if="props.currentIcon && crumb.path === props.path" class="shrink-0" aria-hidden="true">{{ props.currentIcon }}</span>
        {{ crumb.label }}
      </RouterLink>
    </template>
  </nav>
</template>
