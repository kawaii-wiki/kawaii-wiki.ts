import type { DateFormatStyle } from './markdown.ts'

export interface NavLink {
  readonly label: string
  readonly url: string
  readonly icon: string
  readonly children: NavLink[]
}

export interface NavLinkInput {
  readonly label: string
  readonly url: string
  readonly icon?: string
  readonly children?: NavLinkInput[]
}

export type BuiltInNavKey = 'changes' | 'events' | 'graph' | 'redirects' | 'templates' | 'new'

export interface BuiltInNavItem {
  readonly key: BuiltInNavKey
  readonly visible: boolean
}

export type SiteTheme = 'system' | 'light' | 'dark'
export type ThemePreset = 'classic' | 'kawaii' | 'pop' | 'minimal' | 'gamer' | 'custom'
export type SiteFontFamily = 'system' | 'rounded' | 'maru' | 'sans-jp' | 'serif'
export type SiteBackgroundType = 'none' | 'color' | 'gradient' | 'pattern' | 'image'
export interface SiteBackground {
  readonly type: SiteBackgroundType
  readonly value: string
  readonly overlayOpacity: number
}
export type RegistrationMode = 'open' | 'off'
export type EditorMode = 'markdown' | 'visual'

export interface SiteSettings {
  readonly siteTitle: string
  readonly accentColor: string
  readonly theme: SiteTheme
  readonly themePreset: ThemePreset
  readonly fontFamily: SiteFontFamily
  readonly background: SiteBackground
  readonly registration: RegistrationMode
  readonly privateWiki: boolean
  readonly requireEmailVerification: boolean
  readonly requireTwoFactor: boolean
  readonly tokenTtlSeconds: number
  readonly assetMaxBytes: number
  readonly defaultEditorMode: EditorMode
  readonly homePath: string
  readonly dailyNotesPath: string
  readonly defaultLocale: string
  readonly timezone: string
  readonly dateFormat: DateFormatStyle
  readonly navLinks: NavLink[]
  readonly navItems: BuiltInNavItem[]
  readonly logoUrl: string
  readonly faviconUrl: string
  readonly footerText: string
  readonly footerLinks: NavLink[]
  readonly customCss: string
  readonly customHeadHtml: string
  readonly enableMath: boolean
  readonly enableEmoji: boolean
  readonly enableMermaid: boolean
  /** The Draw.io editor that diagrams are drawn with, or '' when there is none. */
  readonly drawioUrl: string
  /** The hosts whose pages a reader may load into a frame. */
  readonly embedFrameHosts: string[]
  /** Whether people who can create pages can have a space that only they can see. */
  readonly personalSpaces: boolean
  /** Whether pages can have public links. While it is off, the links that exist do not work. */
  readonly publicSharing: boolean
}

export interface PublicSettings extends SiteSettings {
  readonly mailConfigured: boolean
}

export interface SettingsPatch {
  readonly siteTitle?: string
  readonly accentColor?: string
  readonly theme?: SiteTheme
  readonly themePreset?: ThemePreset
  readonly fontFamily?: SiteFontFamily
  readonly background?: SiteBackground
  readonly registration?: RegistrationMode
  readonly privateWiki?: boolean
  readonly requireEmailVerification?: boolean
  readonly requireTwoFactor?: boolean
  readonly tokenTtlSeconds?: number
  readonly assetMaxBytes?: number
  readonly defaultEditorMode?: EditorMode
  readonly homePath?: string
  readonly dailyNotesPath?: string
  readonly defaultLocale?: string
  readonly timezone?: string
  readonly dateFormat?: DateFormatStyle
  readonly navLinks?: NavLinkInput[]
  readonly navItems?: BuiltInNavItem[]
  readonly logoUrl?: string
  readonly faviconUrl?: string
  readonly footerText?: string
  readonly footerLinks?: NavLinkInput[]
  readonly customCss?: string
  readonly customHeadHtml?: string
  readonly enableMath?: boolean
  readonly enableEmoji?: boolean
  readonly enableMermaid?: boolean
  readonly drawioUrl?: string
  readonly embedFrameHosts?: string[]
  readonly personalSpaces?: boolean
  readonly publicSharing?: boolean
}

export const BUILT_IN_NAV_KEYS: readonly BuiltInNavKey[] = [
  'changes',
  'events',
  'graph',
  'redirects',
  'templates',
  'new',
]

export const SITE_SETTING_KEYS = [
  'siteTitle',
  'accentColor',
  'theme',
  'themePreset',
  'fontFamily',
  'background',
  'registration',
  'privateWiki',
  'requireEmailVerification',
  'requireTwoFactor',
  'tokenTtlSeconds',
  'assetMaxBytes',
  'defaultEditorMode',
  'homePath',
  'dailyNotesPath',
  'defaultLocale',
  'timezone',
  'dateFormat',
  'navLinks',
  'navItems',
  'logoUrl',
  'faviconUrl',
  'footerText',
  'footerLinks',
  'customCss',
  'customHeadHtml',
  'enableMath',
  'enableEmoji',
  'enableMermaid',
  'drawioUrl',
  'embedFrameHosts',
  'personalSpaces',
  'publicSharing',
] as const satisfies readonly (keyof SiteSettings)[]

export type SiteSettingKey = (typeof SITE_SETTING_KEYS)[number]

export const defaultNavItems = (): BuiltInNavItem[] =>
  BUILT_IN_NAV_KEYS.map((key) => ({ key, visible: true }))

export const DEFAULT_NAV_ITEMS: BuiltInNavItem[] = defaultNavItems()

export const defaultSiteSettings = (): SiteSettings => ({
  siteTitle: 'kawaii-wiki.ts',
  accentColor: '#c2185b',
  theme: 'system',
  themePreset: 'classic',
  fontFamily: 'system',
  background: { type: 'none', value: '', overlayOpacity: 0 },
  registration: 'open',
  privateWiki: false,
  requireEmailVerification: false,
  requireTwoFactor: false,
  tokenTtlSeconds: 30 * 24 * 60 * 60,
  assetMaxBytes: 25 * 1024 * 1024,
  defaultEditorMode: 'visual',
  homePath: 'home',
  dailyNotesPath: 'journal',
  defaultLocale: 'und',
  timezone: 'UTC',
  dateFormat: 'medium',
  navLinks: [],
  navItems: defaultNavItems(),
  logoUrl: '',
  faviconUrl: '',
  footerText: '',
  footerLinks: [],
  customCss: '',
  customHeadHtml: '',
  enableMath: false,
  enableEmoji: true,
  enableMermaid: false,
  drawioUrl: '',
  embedFrameHosts: [],
  personalSpaces: false,
  publicSharing: true,
})

export const DEFAULT_SITE_SETTINGS: SiteSettings = defaultSiteSettings()

export const defaultPublicSettings = (): PublicSettings => ({
  ...defaultSiteSettings(),
  mailConfigured: false,
})

export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = defaultPublicSettings()
