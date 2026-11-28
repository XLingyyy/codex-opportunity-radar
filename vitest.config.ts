import { defineConfig } from 'vitest/config';

// pretest builds the workspaces so unit tests and the stdio child use their public ESM entry points.
export default defineConfig({
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'apps/desktop/test/**/*.test.{ts,mjs}',
      'scripts/**/*.test.mjs',
    ],
  },
});
