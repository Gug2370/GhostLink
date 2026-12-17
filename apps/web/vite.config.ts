import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    https: {
      key: readFileSync(new URL('../../certs/ghostlink-key.pem', import.meta.url)),
      cert: readFileSync(new URL('../../certs/ghostlink.pem', import.meta.url)),
    },
    proxy: {
      '/socket.io': {
        target: 'http://127.0.0.1:4317',
        ws: true,
      },
    },
  },
})
