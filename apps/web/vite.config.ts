import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import unoConfig from './uno.config.ts'

/** Excalidraw's fonts, served by the wiki itself so that drawing does not ask another service for them. */
const excalidrawFonts = (): Plugin => {
  const root = join(dirname(createRequire(import.meta.url).resolve('@excalidraw/excalidraw')), 'fonts')
  const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })
  return {
    name: 'excalidraw-fonts',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = /\/excalidraw\/fonts\/([\w./-]+\.woff2)(?:$|\?)/.exec(request.url ?? '')?.[1]
        const file = name && join(root, name)
        if (!file || !file.startsWith(root + sep) || !existsSync(file)) return next()
        response.setHeader('content-type', 'font/woff2')
        response.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const file of files(root)) {
        this.emitFile({ type: 'asset', fileName: `excalidraw/fonts/${relative(root, file).split(sep).join('/')}`, source: readFileSync(file) })
      }
    },
  }
}

export default defineConfig({
  base: '/ui/',
  plugins: [vue(), UnoCSS({ ...unoConfig, configFile: false }), excalidrawFonts()],
  resolve: {
    dedupe: [
      '@codemirror/state',
      '@codemirror/view',
      '@codemirror/language',
      '@codemirror/autocomplete',
      '@lezer/common',
    ],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Consume the core package as TypeScript source so Vite transpiles it.
      '@kawaii-wiki/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
    },
  },
  server: {
    // 5180 (not Vite's default 5173) to avoid colliding with other local dev
    // servers; strictPort:false so it falls back to the next free port anyway.
    port: 5180,
    strictPort: false,
  },
  build: {
    chunkSizeWarningLimit: 750,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              // Mermaid is absent on purpose: it already splits itself per
              // diagram type, and one merged chunk would also capture Vite's
              // preload helper, making every page download it up front.
              name(id) {
                if (!id.includes('/node_modules/')) return null
                if (
                  id.includes('/@codemirror/')
                  || id.includes('/codemirror/')
                  || id.includes('/y-codemirror.next/')
                ) return 'vendor-editor'
                if (
                  id.includes('/yjs/')
                  || id.includes('/y-protocols/')
                  || id.includes('/y-websocket/')
                  || id.includes('/lib0/')
                ) return 'vendor-collab'
                if (id.includes('/katex/')) return 'vendor-katex'
                if (id.includes('/highlight.js/')) return 'vendor-highlight'
                if (id.includes('/markdown-it')) return 'vendor-markdown'
                if (id.includes('/@simplewebauthn/')) return 'vendor-auth'
                if (
                  id.includes('/@vue/')
                  || id.includes('/vue/')
                  || id.includes('/vue-router/')
                  || id.includes('/pinia/')
                ) return 'vendor-vue'
                return null
              },
            },
          ],
        },
      },
    },
  },
  test: {
    environment: 'happy-dom',
    setupFiles: ['./src/test/setup.ts'],
    restoreMocks: true,
  },
})
