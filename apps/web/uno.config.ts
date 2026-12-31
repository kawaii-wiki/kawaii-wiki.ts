import { defineConfig, presetTypography, presetWind3 } from 'unocss'
import type { Theme } from '@unocss/preset-mini'

const unoConfig = defineConfig({
  // Some shared controls select a shortcut dynamically. Keep their complete
  // styles in production builds instead of relying on static class extraction.
  safelist: ['btn', 'btn-primary', 'btn-ghost', 'btn-danger', 'btn-danger-solid'],
  presets: [
    // `dark: 'class'` → dark mode is driven by a `.dark` class on <html>, which
    // useTheme() sets from the user's choice (or the OS in system mode).
    presetWind3({ dark: 'class' }),
    presetTypography<Theme>(),
  ],
  theme: {
    fontFamily: {
      sans: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      mono: 'ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, monospace',
    },
  },
  shortcuts: {
    btn: 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius)] text-sm font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--c-surface)]',
    // The accent colour comes from the `--accent` CSS variable so the admin
    // "Accent colour" setting can retint every primary surface at runtime.
    'btn-primary': 'btn bg-[var(--c-accent)] text-[var(--c-on-accent)] hover:bg-[var(--accent-hover)]',
    'btn-ghost': 'btn text-[var(--c-text-muted)] hover:bg-[var(--c-surface-muted)]',
    'btn-danger': 'btn text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950',
    // Only for the button that carries out a destructive step inside a dialog.
    'btn-danger-solid': 'btn bg-red-600 text-white hover:bg-red-700',
    'menu-item': 'block w-full rounded px-3 py-2 text-left text-sm hover:bg-[var(--c-surface-muted)] disabled:opacity-50 disabled:pointer-events-none',
    'page-title': 'text-[length:var(--fs-title)] font-bold leading-tight',
    input:
      'w-full px-3 py-2 rounded-[var(--radius)] border border-[var(--c-border)] bg-[var(--c-surface)] outline-none focus:border-[var(--c-accent-text)] focus:ring-1 focus:ring-[var(--c-accent-text)] transition',
    card: 'rounded-[var(--radius)] border border-[var(--c-border)] bg-[var(--c-surface)]',
    // Not `link-…`: UnoCSS reads that as the `:link` variant and leaves the shortcut out.
    'quiet-link': 'rounded-sm text-[var(--c-accent-text)] hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--c-surface)]',
    // A date that opens the dialog for choosing it, told apart from the links to pages beside it.
    'base-date-button': 'rounded border border-[var(--c-border)] px-1.5 py-0.5 text-left text-sm text-[var(--c-text-muted)] hover:bg-[var(--c-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-accent-text)] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11',
  },
})

export default unoConfig
