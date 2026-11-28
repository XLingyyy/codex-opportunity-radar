import tsParser from '@typescript-eslint/parser';
export default [
  {
    ignores: [
      '**/dist/**',
      'packages/codex-backend/protocol/**',
      'workspace/**',
      'workspaces/**',
      'node_modules/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx,cts,mts,js,mjs}'],
    languageOptions: { parser: tsParser },
    rules: {
      'no-debugger': 'error',
      'no-dupe-else-if': 'error',
      'no-fallthrough': 'error',
      'no-constant-binary-expression': 'error',
      'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
      'prefer-const': 'error',
      eqeqeq: 'error',
    },
  },
];
