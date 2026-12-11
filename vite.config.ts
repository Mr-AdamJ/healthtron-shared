/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        // Split rarely-changing vendor code into its own chunks so the
        // browser cache survives app-code redeploys. Supabase is ~150KB
        // and almost never bumped; React/ReactDOM together are ~140KB.
        // Function form (vs. object) because Vite 8's TS types only expose
        // ManualChunksFunction on this position.
        manualChunks(id) {
          if (id.includes('node_modules/@supabase/')) return 'supabase'
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/scheduler/')
          ) return 'react'
        },
      },
    },
  },
  // Run tests in the default node environment — store tests shim their own
  // localStorage via vi.stubGlobal (the Vitest 4 + Node 25 default
  // experimental-localStorage is missing methods like clear). Globals stay
  // off — tests import { describe, it, expect, vi } explicitly so
  // tsconfig.app.json doesn't need a vitest types entry. If a future test
  // needs a real DOM, add `/** @vitest-environment jsdom */` to that file
  // and reinstall jsdom.
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.mjs', '.claude/hooks/*.test.mjs'],
  },
})
