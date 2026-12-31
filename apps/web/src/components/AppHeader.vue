<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { defaultPublicSettings } from '@kawaii-wiki/core'
import { Api, type PublicSettings } from '@/lib/api'
import { useAuth } from '@/stores/auth'
import { useSpaces } from '@/stores/spaces'
import { localeOptions, setDateFormatSettings, useI18n, type Locale, type MessageKey } from '@/lib/i18n'
import { useMenuDismiss } from '@/composables/useMenuDismiss'
import { useAiStatus } from '@/composables/useAiStatus'
import { useTheme, applySiteDefault } from '@/composables/useTheme'
import { applyBranding } from '@/lib/branding'
import { assetSessionChanges } from '@/lib/assetSession'
import { setMarkdownFeatureSettings } from '@/lib/markdownEnhance'
import { shortcutLabel } from '@/lib/platform'
import { realtimeStatus } from '@/lib/realtime'
import NotificationBell from '@/components/NotificationBell.vue'
import AppIcon, { type AppIconName } from '@/components/AppIcon.vue'

const router = useRouter()
const auth = useAuth()
const spaces = useSpaces()
const { t, locale, setLocale } = useI18n()
const ai = useAiStatus(() => auth.user?.id)
const theme = useTheme()
const themeIcon = computed<AppIconName>(() => (theme.mode.value === 'light' ? 'sun' : theme.mode.value === 'dark' ? 'moon' : 'monitor'))
const themeLabel = computed(() => `${t('theme')}: ${t(theme.mode.value === 'light' ? 'themeLight' : theme.mode.value === 'dark' ? 'themeDark' : 'themeSystem')}`)
const q = ref('')
const settings = ref<PublicSettings>(defaultPublicSettings())
const headerEl = ref<HTMLElement | null>(null)
const homeTo = computed(() => `/${settings.value.homePath || 'home'}`)
const commandShortcut = shortcutLabel('K')
const realtimeMessages = {
  connected: { label: 'liveConnected', short: 'liveStatusConnected' },
  connecting: { label: 'liveConnecting', short: 'liveStatusConnecting' },
  reconnecting: { label: 'liveReconnecting', short: 'liveStatusConnecting' },
  offline: { label: 'liveOffline', short: 'liveOffline' },
} as const satisfies Record<typeof realtimeStatus.value, { label: MessageKey; short: MessageKey }>
const realtimeLabel = computed(() => t(realtimeMessages[realtimeStatus.value].label))
const realtimeShortLabel = computed(() => t(realtimeMessages[realtimeStatus.value].short))
const builtInNav = computed(() => {
  const definitions = {
    changes: { to: '/_changes', label: t('recentChanges'), show: true },
    events: { to: '/_events', label: t('events'), show: true },
    graph: { to: '/_graph', label: t('graph'), show: true },
    redirects: { to: '/_redirects', label: t('redirects'), show: auth.canEdit },
    templates: { to: '/_templates', label: t('templates'), show: auth.canEdit },
    new: { to: '/_new', label: t('newPage'), show: spaces.canEditSomewhere },
  }
  return settings.value.navItems
    .filter((item) => item.visible)
    .map((item) => ({ key: item.key, ...definitions[item.key] }))
    .filter((item) => item.show)
})

function onLocaleChange(event: Event): void {
  setLocale((event.target as HTMLSelectElement).value as Locale)
}

function submitSearch(): void {
  const query = q.value.trim()
  if (query) router.push({ name: 'search', query: { q: query } })
}

function openCommandPalette(): void {
  window.dispatchEvent(new Event('open-command-palette'))
}

function openMobileNavigation(): void {
  window.dispatchEvent(new Event('open-mobile-navigation'))
}

function signOut(): void {
  closeMenus()
  auth.logout()
}

const closeMenus = useMenuDismiss(headerEl)
let removeRouteHook: (() => void) | null = null

onMounted(() => {

  removeRouteHook = router.afterEach(closeMenus)
})

onBeforeUnmount(() => {

  removeRouteHook?.()
})

onMounted(async () => {
  try {
    settings.value = await Api.publicSettings()
    applyBranding(settings.value)
    setMarkdownFeatureSettings(settings.value)
    setDateFormatSettings(settings.value)
    applySiteDefault(settings.value.theme)
  } catch {
    /* keep defaults */
  }
})
</script>

<template>
  <header
    ref="headerEl"
    class="app-shell-header sticky top-0 z-10 border-b border-[var(--c-border)] bg-[var(--c-surface)]/90 backdrop-blur"
  >
    <div class="relative mx-auto flex min-h-14 min-w-0 max-w-7xl items-center max-md:flex-wrap gap-1.5 px-2 sm:gap-3 sm:px-4">
      <button
        class="btn-ghost icon-control h-9 w-9 shrink-0 px-0 md:hidden"
        type="button"
        :aria-label="t('openNavigation')"
        :title="t('openNavigation')"
        :data-tooltip="t('openNavigation')"
        data-tooltip-align="start"
        @click="openMobileNavigation"
      >
        <AppIcon name="menu" />
      </button>

      <RouterLink :to="homeTo" :aria-label="settings.siteTitle" class="flex min-w-0 items-center gap-1.5 text-lg font-bold">
        <!-- In a private wiki the logo can be asked for before the reader may see it. -->
        <img v-if="settings.logoUrl" :key="assetSessionChanges" :src="settings.logoUrl" alt="" class="h-7 w-7 rounded object-cover" />
        <span v-else class="brand-mark" aria-hidden="true">
          <AppIcon name="sparkles" :size="18" />
        </span>
        <span class="hidden max-w-[15rem] truncate sm:inline">{{ settings.siteTitle }}</span>
      </RouterLink>

      <form class="app-header-search hidden min-w-32 max-w-md flex-1 sm:block" @submit.prevent="submitSearch">
        <input v-model="q" class="input w-full py-1.5 text-sm sm:text-base" :placeholder="t('search')" :aria-label="t('search')" />
      </form>


      <div class="app-header-actions ml-auto flex min-w-0 max-w-full shrink-0 items-center gap-1 max-md:flex-wrap max-md:justify-end sm:gap-2">
        <span
          class="hidden items-center gap-1.5 text-xs text-[var(--c-text-muted)] 2xl:inline-flex"
          :title="realtimeLabel"
          role="status"
        >
          <span
            class="h-2 w-2 rounded-full"
            :class="realtimeStatus === 'connected' ? 'bg-emerald-500' : realtimeStatus === 'offline' ? 'bg-gray-400' : 'bg-amber-500 animate-pulse'"
            aria-hidden="true"
          ></span>
          {{ realtimeShortLabel }}
        </span>
        <!-- Stands in for the sidebar's "New page" button while the sidebar is a drawer. -->
        <RouterLink
          v-if="spaces.canEditSomewhere"
          to="/_new"
          class="btn-ghost icon-control h-9 w-9 px-0 md:hidden"
          :title="t('newPage')"
          :aria-label="t('newPage')"
        >
          <AppIcon name="plus" />
        </RouterLink>
        <NotificationBell v-if="auth.isAuthed" />
        <button
          class="btn-ghost icon-control h-9 w-9 px-0 sm:hidden"
          type="button"
          :title="t('searchAndCommands')"
          :aria-label="t('searchAndCommands')"
          :data-tooltip="`${t('searchAndCommands')} (${commandShortcut})`"
          @click="openCommandPalette"
        >
          <AppIcon name="search" />
        </button>
        <details class="sm:relative">
          <summary
            class="btn-ghost icon-control flex h-9 w-9 cursor-pointer list-none items-center justify-center px-0"
            :aria-label="auth.isAuthed ? t('accountMenu') : t('displayMenu')"
            :title="auth.isAuthed ? t('accountMenu') : t('displayMenu')"
            :data-tooltip="auth.isAuthed ? t('accountMenu') : t('displayMenu')"
            data-tooltip-align="end"
          >
            <AppIcon :name="auth.isAuthed ? 'user' : 'sliders'" />
          </summary>
          <div class="absolute inset-x-2 top-full mt-2 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-1 shadow-lg sm:left-auto sm:right-0 sm:w-64">
            <template v-if="auth.user">
              <RouterLink :to="{ name: 'user-profile', params: { id: auth.user.id } }" class="menu-item">
                <span class="block truncate font-semibold">{{ auth.user.name }}</span>
                <span class="block text-xs text-[var(--c-text-muted)]">{{ t('viewProfile') }}</span>
              </RouterLink>
              <RouterLink to="/_reviews" class="menu-item">{{ t('waitingReviews') }}</RouterLink>
              <hr class="my-1 border-[var(--c-border)]" />
            </template>
            <label class="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span>{{ t('displayLanguage') }}</span>
              <select class="input w-auto py-1 text-sm" :value="locale" @change="onLocaleChange">
                <option v-for="option in localeOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
            </label>
            <button class="menu-item flex items-center justify-between gap-3" type="button" @click="theme.cycle()">
              <span>{{ themeLabel }}</span>
              <AppIcon :name="themeIcon" :size="16" />
            </button>
            <template v-if="auth.isAuthed">
              <hr class="my-1 border-[var(--c-border)]" />
              <button class="menu-item" type="button" @click="signOut">{{ t('signOut') }}</button>
            </template>
          </div>
        </details>
        <details class="sm:relative">
          <summary
            class="btn-ghost icon-control flex h-9 w-9 cursor-pointer list-none items-center justify-center px-0"
            :aria-label="t('openMenu')"
            :title="t('openMenu')"
            :data-tooltip="t('openMenu')"
            data-tooltip-align="end"
          >
            <AppIcon name="more" />
          </summary>
          <div class="absolute inset-x-2 top-full mt-2 flex flex-col sm:left-auto sm:right-0 sm:w-72 rounded-md border border-[var(--c-border)] bg-[var(--c-surface)] p-1 shadow-lg">
            <button class="menu-item hidden sm:flex sm:items-center sm:justify-between" type="button" @click="openCommandPalette(); closeMenus()">
              <span>{{ t('searchAndCommands') }}</span>
              <kbd class="text-xs text-[var(--c-text-muted)]">{{ commandShortcut }}</kbd>
            </button>
            <template v-for="link in settings.navLinks" :key="'mobile:' + link.url + link.label">
              <a v-if="!link.children.length" class="rounded px-3 py-2 text-sm hover:bg-[var(--c-surface-muted)]" :href="link.url">
                <span v-if="link.icon">{{ link.icon }} </span>{{ link.label }}
              </a>
              <div v-else class="px-3 py-2 text-sm">
                <div class="font-medium"><span v-if="link.icon">{{ link.icon }} </span>{{ link.label }}</div>
                <a
                  v-for="child in link.children"
                  :key="'mobile-child:' + child.url + child.label"
                  class="mt-1 block rounded px-2 py-1 text-[var(--c-text-muted)] hover:bg-[var(--c-surface-muted)]"
                  :href="child.url"
                >
                  <span v-if="child.icon">{{ child.icon }} </span>{{ child.label }}
                </a>
              </div>
            </template>
            <RouterLink v-if="ai?.available" to="/_ask" class="rounded px-3 py-2 text-sm hover:bg-[var(--c-surface-muted)]">{{ t('aiAskWiki') }}</RouterLink>
            <RouterLink to="/_spaces" class="rounded px-3 py-2 text-sm hover:bg-[var(--c-surface-muted)]">{{ t('spaces') }}</RouterLink>
            <RouterLink
              v-for="item in builtInNav"
              :key="'mobile:' + item.key"
              :to="item.to"
              class="rounded px-3 py-2 text-sm hover:bg-[var(--c-surface-muted)]"
            >
              {{ item.label }}
            </RouterLink>
            <RouterLink
              v-if="auth.isAdmin"
              to="/_admin"
              class="rounded px-3 py-2 text-sm hover:bg-[var(--c-surface-muted)]"
            >
              {{ t('admin') }}
            </RouterLink>
          </div>
        </details>
        <RouterLink v-if="!auth.isAuthed" to="/_login" class="btn-ghost shrink-0">{{ t('signIn') }}</RouterLink>
      </div>
    </div>
  </header>
</template>
