<script setup lang="ts">
/** Who can open each space of the source here, side by side, before and after it is written. */
import type { MigrationChecks } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { migrationRemark } from '@/lib/migrations'

type Space = NonNullable<MigrationChecks['spaceAccess']>[number]

defineProps<{ spaces: readonly Space[] }>()
const { t } = useI18n()

const ROLES = { viewer: 'spaceRoleViewer', editor: 'spaceRoleEditor', full: 'spaceRoleFull' } as const
const memberText = ({ type, name, role }: Space['members'][number]): string =>
  t('migrationSpaceAccessMember', { name: type === 'everyone' ? t('spaceEveryone') : name ?? '', role: t(ROLES[role]) })
</script>

<template>
  <table class="w-full max-w-3xl text-sm max-sm:block">
    <caption class="pb-1 text-left font-semibold max-sm:block">{{ t('migrationSpaceAccess') }}</caption>
    <thead class="max-sm:sr-only">
      <tr class="text-left text-[var(--c-text-muted)]">
        <th scope="col" class="w-1/4 py-1 pr-3 font-normal">{{ t('migrationSpaceAccessSpace') }}</th>
        <th scope="col" class="py-1 pr-3 font-normal">{{ t('migrationSpaceAccessReaders') }}</th>
        <th scope="col" class="w-1/6 py-1 font-normal">{{ t('migrationSpaceAccessPages') }}</th>
      </tr>
    </thead>
    <tbody class="max-sm:block">
      <tr v-for="space in spaces" :key="space.key" class="border-t border-[var(--c-border)] align-top max-sm:grid max-sm:py-2">
        <th scope="row" class="break-words py-2 pr-3 text-left font-semibold max-sm:py-0">
          {{ space.name }} <span v-if="space.name !== space.key" class="font-normal text-[var(--c-text-muted)]">{{ space.key }}</span>
        </th>
        <td class="break-words py-2 pr-3 max-sm:py-1">
          <p v-if="space.readers === 'members'">
            {{ space.members.length ? space.members.map(memberText).join(t('listSeparator')) : t('migrationSpaceAccessAdmins') }}
          </p>
          <p v-else :class="space.readers === 'open' ? 'text-red-700 dark:text-red-400' : ''">
            {{ t(space.readers === 'open' ? 'migrationSpaceAccessOpen' : 'migrationSpaceAccessNone') }}
          </p>
          <p v-for="(remark, index) in space.remarks" :key="index" class="text-[var(--c-text-muted)]">{{ migrationRemark(remark) }}</p>
        </td>
        <td class="py-2 max-sm:py-0 max-sm:text-[var(--c-text-muted)]">
          <span class="sm:hidden">{{ t('migrationSpaceAccessPages') }}{{ t('labelSeparator') }}</span>{{ space.pages }}
          <span v-if="space.held" class="block max-sm:inline max-sm:pl-2">{{ t('migrationSpaceAccessHeld', { count: space.held }) }}</span>
        </td>
      </tr>
    </tbody>
  </table>
</template>
