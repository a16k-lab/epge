import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const DATA_FILE = path.join(ROOT, 'public', 'data', 'eips.json')
const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000

/**
 * Keeps the proposal dataset fresh while the app is served: refreshes on
 * start when the data is missing or older than 24 hours, then again every
 * 24 hours. The build script swaps its output atomically, so a running app
 * never sees a half-written dataset mid-refresh.
 */
function dataRefreshPlugin(): Plugin {
  let refreshing = false
  let timer: ReturnType<typeof setInterval> | undefined

  const refresh = (reason: string) => {
    if (refreshing) return
    refreshing = true
    console.log(`[epge] refreshing the proposal dataset: ${reason}`)
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'build-data.mjs')], {
      stdio: 'inherit',
    })
    child.on('error', (err) => {
      refreshing = false
      console.error(`[epge] dataset refresh could not start: ${err.message}`)
    })
    child.on('exit', (code) => {
      refreshing = false
      if (code === 0) console.log('[epge] dataset refreshed')
      else console.error(`[epge] dataset refresh failed (exit code ${code}); keeping existing data`)
    })
  }

  const start = () => {
    if (timer) return
    let ageMs = Infinity
    try {
      ageMs = Date.now() - fs.statSync(DATA_FILE).mtimeMs
    } catch {
      // No dataset yet; refresh immediately.
    }
    if (ageMs > REFRESH_INTERVAL_MS) {
      refresh(ageMs === Infinity ? 'no dataset found' : 'dataset is older than 24 hours')
    }
    timer = setInterval(() => refresh('scheduled 24 hour refresh'), REFRESH_INTERVAL_MS)
    timer.unref()
  }

  return {
    name: 'epge-data-refresh',
    configureServer() {
      start()
    },
    configurePreviewServer() {
      start()
    },
  }
}

export default defineConfig({
  plugins: [react(), dataRefreshPlugin()],
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      // Dataset refreshes rewrite thousands of files; without this every one
      // triggers a full page reload that wipes the running app's state. The
      // in-app hourly check surfaces new data with a gentle Reload button.
      ignored: ['**/.data-cache/**', '**/public/**'],
    },
  },
})
