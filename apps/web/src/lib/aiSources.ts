import type { useI18n } from './i18n'

/** Says where a provider is, in the words of the screens. */
export const destinationOf = (
  t: ReturnType<typeof useI18n>['t'], { locality, host }: { readonly locality: string; readonly host: string | null },
): string => {
  if (locality === 'local') return t('aiWhereLocal')
  return host ? t('aiWhereHost', { host }) : t('aiWhereOutside')
}

/** Where a page that AI names is opened: at the heading above the words that are quoted. */
export const sourceRoute = ({ path, anchor }: { readonly path: string; readonly anchor: string }) =>
  ({ path: `/${path}`, hash: anchor ? `#${anchor}` : '' })
