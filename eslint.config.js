// ESLint flat config for every workspace. Type-unaware rules only, so lint stays fast and
// needs no build. Packages may add a block here for their own globs (append-only).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/*.generated.ts',
      'fixtures/**',
      'packages/kit/files/**',
      'playwright-report/**',
      'test-results/**',
      '.work/**',
      '.demo/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        console: 'readonly',
        process: 'readonly',
        URL: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // Web app design system (expert review 2026-11-29, design-system F1): glyphs come from ICON
    // (ui/icons.ts) or ENTITY/STEP (ui/types.ts), never typed into JSX. Scoped to the folders
    // already clean (ui/, library/); other apps/web folders can join as they move onto ICON.
    files: ['apps/web/src/ui/**/*.tsx', 'apps/web/src/library/**/*.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'JSXText[value=/[\\u2190-\\u2BFF\\u00D7]/]', message: 'Use ICON (ui/icons.ts) or ENTITY/STEP glyphs (ui/types.ts), not a literal glyph in JSX.' },
        { selector: 'JSXExpressionContainer > Literal[value=/[\\u2190-\\u2BFF\\u00D7]/]', message: 'Use ICON (ui/icons.ts) or ENTITY/STEP glyphs (ui/types.ts), not a literal glyph in JSX.' },
      ],
    },
  },
);
