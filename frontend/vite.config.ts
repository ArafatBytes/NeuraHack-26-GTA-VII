import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // dev server borrows the API from the running compose stack (nginx on :8080)
  // fs.allow: the Docs page bundles ../docs and ../README.md
  server: { proxy: { '/api': process.env.API_PROXY ?? 'http://localhost:8080' }, fs: { allow: ['..'] } },
})
