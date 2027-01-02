import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

const configDir = path.dirname(fileURLToPath(import.meta.url))

/**
 * Validates and normalizes the backend proxy origin from VITE_BACKEND_URL.
 */
function resolveBackendTarget(rawUrl) {
  const candidate = (rawUrl ?? '').trim() || 'http://localhost:5000'
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error(`Invalid VITE_BACKEND_URL "${candidate}": expected a valid http(s) URL.`)
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Invalid VITE_BACKEND_URL "${candidate}": protocol must be http or https.`)
  }
  return parsed.origin
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, configDir, 'VITE_')
  const rawTarget = (process.env.VITE_BACKEND_URL ?? '').trim() || env.VITE_BACKEND_URL
  const target = resolveBackendTarget(rawTarget)
  const createProxyEntry = () => ({
    target,
    changeOrigin: true,
    secure: false,
  })

  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': createProxyEntry(),
        '/uploads': createProxyEntry(),
      },
    },
  }
})
