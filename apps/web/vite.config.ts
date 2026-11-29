/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The web app runs @flowbench/core in the browser. Workspace packages export their TS sources,
// so Vite compiles them with the app; `.js` specifiers in core resolve to the `.ts` files.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist', chunkSizeWarningLimit: 1500 },
  test: {
    name: 'web',
    environment: 'node',
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
