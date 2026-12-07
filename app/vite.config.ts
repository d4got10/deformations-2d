import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { rollupOptions: { input: ['index.html','verification.html'] } },
  test: { include: ['tests/**/*.test.ts'] },
} as never);
