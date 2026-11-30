import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    watch: { usePolling: true, interval: 1000 },
    proxy: {
      '/reviews':    { target: 'http://api:8000', changeOrigin: true },
      '/products':   { target: 'http://api:8000', changeOrigin: true },
      '/health':     { target: 'http://api:8000', changeOrigin: true },
      '/analytics':  { target: 'http://api:8000', changeOrigin: true },
      '/datascience':{ target: 'http://api:8000', changeOrigin: true },
    },
  },
})
