/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./src/renderer', import.meta.url));

// The dev server needs its HMR websocket; a built renderer connects to nothing.
const productionCsp: Plugin = {
  name: 'radar-production-csp',
  apply: 'build',
  transformIndexHtml(html) {
    const strict = html.replace(" connect-src 'self' ws://localhost:5199;", " connect-src 'self';");
    if (strict === html) throw new Error('index.html CSP no longer matches the expected policy');
    return strict;
  },
};

export default defineConfig(({ command, mode }) => ({
  root,
  base: './',
  // React Refresh injects an inline preamble. Serve external ESM with Vite HMR under desktop CSP.
  plugins: [...(command === 'serve' && mode === 'desktop' ? [] : [react()]), productionCsp],
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: fileURLToPath(new URL('./dist/renderer', import.meta.url)),
    emptyOutDir: true,
  },
  server: { port: 5199, strictPort: true },
  test: {
    root,
    environment: 'jsdom',
    include: ['**/*.test.tsx'],
  },
}));
