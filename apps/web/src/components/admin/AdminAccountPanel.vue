<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type ProfileLink } from '@/lib/api'
import { useAuth } from '@/stores/auth'
import { useI18n } from '@/lib/i18n'

const { t } = useI18n()
const auth = useAuth()
const name = ref(auth.user?.name ?? '')
const bio = ref(auth.user?.profileBio ?? '')
const coverUrl = ref(auth.user?.profileCoverUrl ?? '')
const links = ref<ProfileLink[]>(auth.user?.profileLinks.length ? [...auth.user.profileLinks] : [{ label: 'YouTube', url: '' }])
const favoritePagesText = ref((auth.user?.profileFavoritePages ?? []).join('\n'))
const currentPassword = ref('')
const newPassword = ref('')
const busy = ref(false)
const message = ref<string | null>(null)
const error = ref<string | null>(null)

async function saveProfile(): Promise<void> {
  busy.value = true
  message.value = null
  error.value = null
  try {
    auth.user = await Api.updateProfile({
      name: name.value,
      bio: bio.value,
      coverUrl: coverUrl.value,
      links: links.value.filter((link) => link.url.trim()),
      favoritePages: favoritePagesText.value.split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean),
    })
    name.value = auth.user.name
    bio.value = auth.user.profileBio
    coverUrl.value = auth.user.profileCoverUrl
    links.value = auth.user.profileLinks.length ? [...auth.user.profileLinks] : [{ label: 'YouTube', url: '' }]
    favoritePagesText.value = auth.user.profileFavoritePages.join('\n')
    message.value = t('profileUpdated')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

async function savePassword(): Promise<void> {
  busy.value = true
  message.value = null
  error.value = null
  try {
    auth.user = await Api.changePassword({
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    })
    currentPassword.value = ''
    newPassword.value = ''
    message.value = t('passwordUpdated')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

function addLink(): void {
  links.value.push({ label: '', url: '' })
}

function removeLink(index: number): void {
  links.value.splice(index, 1)
  if (!links.value.length) addLink()
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex items-center justify-between gap-3">
      <div>
        <h3 class="font-medium">{{ t('profile') }}</h3>
        <p class="text-sm text-[var(--c-text-muted)]">{{ auth.user?.email }}</p>
      </div>
      <button class="btn-ghost" type="button" :disabled="busy || !name.trim()" @click="saveProfile">{{ t('save') }}</button>
    </div>
    <input v-model="name" class="input" :placeholder="t('displayName')" :aria-label="t('displayName')" />
    <textarea v-model="bio" class="input min-h-28" maxlength="2000" :placeholder="t('profileBioPlaceholder')" :aria-label="t('profileBio')"></textarea>
    <input v-model="coverUrl" class="input" :placeholder="t('coverImageUrl')" :aria-label="t('coverImageUrl')" />

    <div class="space-y-2">
      <div class="flex items-center justify-between gap-3">
        <h4 class="text-sm font-medium">{{ t('profileLinks') }}</h4>
        <button class="btn-ghost py-1 text-xs" type="button" @click="addLink">{{ t('addLink') }}</button>
      </div>
      <div v-for="(link, index) in links" :key="index" class="grid gap-2 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto]">
        <input v-model="link.label" class="input" :placeholder="t('linkLabel')" :aria-label="t('numberedLinkLabel', { number: index + 1 })" />
        <input v-model="link.url" class="input" placeholder="https://..." :aria-label="t('numberedLinkUrl', { number: index + 1 })" />
        <button class="btn-ghost" type="button" @click="removeLink(index)">{{ t('remove') }}</button>
      </div>
    </div>

    <textarea
      v-model="favoritePagesText"
      class="input min-h-20 font-mono text-sm"
      :placeholder="t('featuredPagePathsPlaceholder')"
      :aria-label="t('featuredPagePaths')"
    ></textarea>
    <RouterLink v-if="auth.user" class="btn-ghost w-fit" :to="{ name: 'user-profile', params: { id: auth.user.id } }">
      {{ t('viewPublicProfile') }}
    </RouterLink>

    <div class="grid sm:grid-cols-2 gap-2">
      <input v-model="currentPassword" class="input" type="password" :placeholder="t('currentPassword')" :aria-label="t('currentPassword')" autocomplete="current-password" />
      <input v-model="newPassword" class="input" type="password" :placeholder="t('newPassword')" :aria-label="t('newPassword')" autocomplete="new-password" />
    </div>
    <button
      class="btn-primary"
      type="button"
      :disabled="busy || !currentPassword || newPassword.length < 6"
      @click="savePassword"
    >
      {{ t('changePassword') }}
    </button>
    <p v-if="message" class="text-sm text-emerald-700 dark:text-emerald-400">{{ message }}</p>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400">{{ error }}</p>
  </div>
</template>
