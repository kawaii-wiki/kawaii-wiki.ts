<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppHeader from '@/components/AppHeader.vue'
import AppFooter from '@/components/AppFooter.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import ShortcutsHelp from '@/components/ShortcutsHelp.vue'
import DrawerSheet from '@/components/DrawerSheet.vue'
import EmptyState from '@/components/EmptyState.vue'
import PageTree from '@/components/PageTree.vue'
import DialogHost from '@/components/DialogHost.vue'
import ToastHost from '@/components/ToastHost.vue'
import { useAuth } from '@/stores/auth'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import { useAiStatus } from '@/composables/useAiStatus'
import { useI18n } from '@/lib/i18n'
import AppIcon from '@/components/AppIcon.vue'

const auth = useAuth()
const ai = useAiStatus(() => auth.user?.id)
const pages = usePages()
const spaces = useSpaces()
const route = useRoute()
const shelllessLayout = computed(() => route.name === 'shared' || route.name === 'form' || route.name === 'setup')
const adminLayout = computed(() => route.name === 'admin')
const mobileNavOpen = ref(false)
const mainEl = ref<HTMLElement | null>(null)
const desktopSidebarOpen = ref(typeof window === 'undefined' || !window.localStorage
  ? true
  : window.localStorage.getItem('kawaii-wiki.ts:desktop-sidebar-open') !== 'false')
const { t } = useI18n()

const refreshPagesForWikiLayout = (): void => {
  if (shelllessLayout.value) return
  void pages.refresh()
  void spaces.refresh()
}

const openMobileNavigation = (): void => {
  mobileNavOpen.value = true
}

const toggleDesktopSidebar = (): void => {
  desktopSidebarOpen.value = !desktopSidebarOpen.value
  window.localStorage?.setItem('kawaii-wiki.ts:desktop-sidebar-open', String(desktopSidebarOpen.value))
}

onMounted(() => {
  refreshPagesForWikiLayout()
  window.addEventListener('open-mobile-navigation', openMobileNavigation)
})
onBeforeUnmount(() => {
  window.removeEventListener('open-mobile-navigation', openMobileNavigation)
})
watch([shelllessLayout, () => auth.user?.id], refreshPagesForWikiLayout)
watch(() => route.fullPath, () => {
  mobileNavOpen.value = false
})
watch(() => route.path, async () => {
  await nextTick()
  mainEl.value?.focus({ preventScroll: true })
})
</script>

<template>
  <div class="flex min-h-screen min-w-0 max-w-full flex-col overflow-x-clip">
    <a
      v-if="!shelllessLayout"
      href="#main"
      class="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-[var(--radius)] focus:bg-[var(--c-accent)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-white"
    >
      {{ t('skipToContent') }}
    </a>
    <AppHeader v-if="!shelllessLayout" />
    <DrawerSheet v-if="!shelllessLayout" v-model:open="mobileNavOpen" :title="t('pages')">
      <div class="mb-3 flex items-center justify-between gap-2">
        <div class="text-xs uppercase tracking-wide text-[var(--c-text-muted)] font-semibold">{{ t('pages') }}</div>
        <RouterLink v-if="spaces.canEditSomewhere" to="/_new" class="btn-ghost gap-1 px-2 py-1 text-xs">
          <AppIcon name="plus" :size="14" />{{ t('newPage') }}
        </RouterLink>
      </div>
      <RouterLink v-if="ai?.available" to="/_ask" class="btn-ghost mb-2 w-full justify-start border border-[var(--c-border)]" @click="mobileNavOpen = false">
        {{ t('aiAskWiki') }}
      </RouterLink>
      <PageTree v-if="pages.list.length || spaces.list.length" :pages="pages.list" />
      <EmptyState
        v-else
        :title="t('noPagesYet')"
        :message="t('createFirstPage')"
      >
        <template #actions>
          <RouterLink v-if="spaces.canEditSomewhere" to="/_new" class="btn-primary">{{ t('newPage') }}</RouterLink>
          <RouterLink v-else to="/_login" class="btn-ghost">{{ t('signIn') }}</RouterLink>
        </template>
      </EmptyState>
    </DrawerSheet>
    <CommandPalette v-if="!shelllessLayout" />
    <ShortcutsHelp v-if="!shelllessLayout" />
    <DialogHost />
    <ToastHost />
    <div
      class="flex min-w-0 w-full flex-1"
      :class="shelllessLayout ? '' : 'max-w-7xl mx-auto px-4 gap-6'"
    >
      <aside
        v-if="!shelllessLayout && !adminLayout"
        class="app-sidebar hidden shrink-0 py-6 transition-[width] md:block"
        :class="desktopSidebarOpen ? 'w-72' : 'w-10'"
      >
        <div class="mb-3 flex h-9 items-center gap-1" :class="desktopSidebarOpen ? 'justify-between px-1' : 'justify-center'">
          <div v-if="desktopSidebarOpen" class="flex items-center gap-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-[var(--c-text-muted)]">
            <AppIcon name="book" :size="14" />{{ t('pages') }}
          </div>
          <div class="flex items-center gap-1">
            <RouterLink v-if="desktopSidebarOpen && spaces.canEditSomewhere" to="/_new" class="btn-ghost gap-1 px-2 py-1 text-xs">
              <AppIcon name="plus" :size="14" />{{ t('newPage') }}
            </RouterLink>
            <button
              class="icon-control btn-ghost h-8 w-8 px-0"
              type="button"
              :aria-label="desktopSidebarOpen ? t('hideSidebar') : t('showSidebar')"
              :data-tooltip="desktopSidebarOpen ? t('hideSidebar') : t('showSidebar')"
              data-tooltip-align="start"
              @click="toggleDesktopSidebar"
            >
              <AppIcon :name="desktopSidebarOpen ? 'chevron-left' : 'chevron-right'" :size="16" />
            </button>
          </div>
        </div>
        <RouterLink v-if="desktopSidebarOpen && ai?.available" to="/_ask" class="btn-ghost mb-2 w-full justify-start border border-[var(--c-border)]">
          {{ t('aiAskWiki') }}
        </RouterLink>
        <PageTree v-if="desktopSidebarOpen && (pages.list.length || spaces.list.length)" :pages="pages.list" />
        <EmptyState
          v-else-if="desktopSidebarOpen"
          :title="t('noPagesYet')"
          :message="t('createFirstPage')"
        >
          <template #actions>
            <RouterLink v-if="spaces.canEditSomewhere" to="/_new" class="btn-primary">{{ t('newPage') }}</RouterLink>
            <RouterLink v-else to="/_login" class="btn-ghost">{{ t('signIn') }}</RouterLink>
          </template>
        </EmptyState>
      </aside>

      <main id="main" ref="mainEl" class="flex-1 min-w-0" :class="shelllessLayout ? '' : 'py-6'" tabindex="-1">
        <RouterView />
      </main>
    </div>
    <AppFooter v-if="!shelllessLayout" />
  </div>
</template>
