// ESLint flat config for every workspace. Type-unaware rules only, so lint stays fast and
// needs no build. Packages may add a block here for their own globs (append-only).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const GLYPH = 'Draw it with <Icon name> or <TypeIcon kind> (ui/Icon.tsx), not a literal glyph in JSX.';
const GLYPH_RULES = [
  { selector: 'JSXText[value=/[\\u2190-\\u2BFF\\u00D7]/]', message: GLYPH },
  { selector: 'JSXExpressionContainer > Literal[value=/[\\u2190-\\u2BFF\\u00D7]/]', message: GLYPH },
  { selector: 'JSXExpressionContainer TemplateElement[value.raw=/[\\u2190-\\u2BFF\\u00D7]/]', message: GLYPH },
];
const ICON_TEXT_RULES = [
  { selector: ':matches(JSXElement, JSXFragment) > JSXExpressionContainer MemberExpression[object.name="ICON"]', message: 'ICON values are text fallbacks: draw the icon with <Icon name> (ui/Icon.tsx).' },
  { selector: ':matches(JSXElement, JSXFragment) > JSXExpressionContainer > MemberExpression[property.name="glyph"]', message: 'A .glyph is a text fallback: draw it with <TypeIcon kind> (ui/Icon.tsx).' },
];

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
    // Web app design system (expert review 2026-11-29, design-system F1; round 2 icons): icons are
    // drawn with <Icon name> / <TypeIcon kind> (ui/Icon.tsx), never a glyph typed into JSX, and
    // never an ICON value or a type's .glyph (text fallbacks) rendered as a JSX child. Scoped to
    // the folders already clean; the others join as they move onto Icon (library/ keeps the
    // literal-glyph ban until it drops its ICON text).
    files: ['apps/web/src/library/**/*.tsx'],
    rules: { 'no-restricted-syntax': ['error', ...GLYPH_RULES] },
  },
  {
    files: [
      'apps/web/src/ui/**/*.tsx',
      'apps/web/src/shell/**/*.tsx',
      'apps/web/src/preview/**/*.tsx',
      'apps/web/src/export/**/*.tsx',
      'apps/web/src/validate/**/*.tsx',
      'apps/web/src/claude/**/*.tsx',
      'apps/web/src/settings/**/*.tsx',
    ],
    rules: { 'no-restricted-syntax': ['error', ...GLYPH_RULES, ...ICON_TEXT_RULES] },
  },
);
