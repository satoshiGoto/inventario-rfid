import { defineConfig } from 'vite';

export default defineConfig({
  root: 'panel',
  build: { outDir: '../dist/panel', emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
