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

// Icons come in three sizes (design-system F1, ui/svg.tsx): 14 inline, 16 controls, 20 page heads.
const SIZE_RULES = [
  {
    selector: 'JSXOpeningElement[name.name=/^(Icon|TypeIcon|AnyIcon|GlyphIcon)$/] > JSXAttribute[name.name="size"] > JSXExpressionContainer > Literal[value!=14][value!=16][value!=20]',
    message: 'Icon sizes are 14 (inline), 16 (controls) or 20 (page heads).',
  },
];

// ADR-0050: the browser holds one live stream, opened only by apps/web/src/live. Anywhere else in
// the web app, a stream of its own (EventSource, a fetch that asks for text/event-stream) or a
// second way to share one (SharedWorker, BroadcastChannel) is refused.
const STREAM_NAMES = new Set(['EventSource', 'SharedWorker', 'BroadcastChannel']);
const ONE_STREAM_MESSAGE = 'ADR-0050: the browser holds one live stream. Read a topic through live() in apps/web/src/live (or a client given `live`), never a stream of your own.';
const oneStream = {
  meta: { type: 'problem', docs: { description: 'One live stream per browser (ADR-0050)' }, schema: [] },
  create(context) {
    return {
      Identifier(node) {
        if (STREAM_NAMES.has(node.name)) context.report({ node, message: ONE_STREAM_MESSAGE });
      },
      Literal(node) {
        if (typeof node.value === 'string' && node.value.toLowerCase().includes('text/event-stream')) context.report({ node, message: ONE_STREAM_MESSAGE });
      },
      TemplateElement(node) {
        if (node.value.raw.toLowerCase().includes('text/event-stream')) context.report({ node, message: ONE_STREAM_MESSAGE });
      },
    };
  },
};
export const FLOWBENCH_PLUGIN = { rules: { 'one-stream': oneStream } };

// Engineering standard R2, R3, R6, R7, R8 (docs/engineering-standard.md): type-aware, strictest
// rules, zero findings, for every package under the standard. A package joins by adding its globs.
const STANDARD_FILES = ['packages/schema/**/*.ts', 'packages/core/**/*.ts', 'packages/contracts/**/*.ts', 'packages/engine/**/*.ts', 'packages/engine-node/**/*.ts', 'packages/service-node/**/*.ts', 'packages/engine-server/**/*.ts', 'packages/fleet-server/**/*.ts', 'packages/node-agent/**/*.ts', 'packages/gateway/**/*.ts', 'packages/agent-acp/**/*.ts', 'packages/registry/**/*.ts', 'packages/library/**/*.ts', 'packages/compiler/**/*.ts', 'packages/workflow-tools/**/*.ts', 'packages/run-tools/**/*.ts', 'packages/assistant/**/*.ts', 'packages/checks/**/*.ts', 'packages/testkit/**/*.ts', 'tests/services/**/*.ts', 'packages/gateway-client/**/*.ts', 'packages/stack/**/*.ts', 'packages/runs-client/**/*.ts', 'packages/run-view/**/*.ts', 'packages/run-import/**/*.ts', 'tests/ui/**/*.ts'];
// Pi's guard extension is a separate program core ships as text, pinned byte for byte by the goldens.
const STANDARD_IGNORES = ['packages/core/pi-guard/**'];
const STANDARD = [
  ...tseslint.configs.strictTypeChecked.map((c) => ({ ...c, files: STANDARD_FILES, ignores: STANDARD_IGNORES })),
  {
    files: STANDARD_FILES,
    ignores: STANDARD_IGNORES,
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: true }],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      'no-empty': ['error', { allowEmptyCatch: false }],
      eqeqeq: 'error',
      // a number reads the same in any template; undefined, objects and the like never do
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // SE3: no code built from text at run time, and no command line built from a string for a shell
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'node:child_process', importNames: ['exec', 'execSync'], message: 'SE3: a shell string can be injected. Use execFile or spawn with an argument list.' },
            { name: 'child_process', message: 'A3: name a built-in with node:. SE3: use execFile or spawn with an argument list.' },
          ],
        },
      ],
    },
  },
  {
    // R7: the scheduler and the fold are pure; time and randomness come in from outside
    files: ['packages/engine/src/**/*.ts', 'packages/run-view/src/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'setTimeout', message: 'R7: the engine core reads no clock.' }, { name: 'setInterval', message: 'R7: the engine core reads no clock.' }],
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Date']", message: 'R7: the engine core reads no clock; time comes from EngineOptions.now.' },
        { selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']", message: 'R7: the engine core reads no clock.' },
        { selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']", message: 'R7: the engine core uses no randomness.' },
      ],
    },
  },
  {
    // R7: the compiler is pure: the same workflow and kit always give the same bytes, so it reads no clock, randomness or process
    files: ['packages/schema/src/**/*.ts', 'packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'setTimeout', message: 'R7: the compiler reads no clock.' },
        { name: 'setInterval', message: 'R7: the compiler reads no clock.' },
        { name: 'process', message: 'R7: the compiler reads no process state; the caller passes what it needs.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Date']", message: 'R7: the compiler reads no clock.' },
        { selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']", message: 'R7: the compiler reads no clock.' },
        { selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']", message: 'R7: the compiler uses no randomness.' },
      ],
    },
  },
  {
    // R8: a test waits on a condition the code signals, never on time
    files: ['packages/schema/test/**/*.ts', 'packages/core/test/**/*.ts', 'packages/contracts/test/**/*.ts', 'packages/engine/test/**/*.ts', 'packages/engine-node/test/**/*.ts', 'packages/service-node/test/**/*.ts', 'packages/engine-server/test/**/*.ts', 'packages/fleet-server/test/**/*.ts', 'packages/node-agent/test/**/*.ts', 'packages/gateway/test/**/*.ts', 'packages/agent-acp/test/**/*.ts', 'packages/registry/test/**/*.ts', 'packages/checks/test/**/*.ts', 'packages/testkit/**/*.ts', 'tests/services/**/*.ts', 'packages/gateway-client/test/**/*.ts', 'packages/stack/test/**/*.ts', 'packages/runs-client/test/**/*.ts', 'packages/run-view/test/**/*.ts', 'packages/run-import/test/**/*.ts', 'tests/ui/**/*.test.ts'],
    rules: { 'no-restricted-globals': ['error', { name: 'setTimeout', message: 'R8: wait on a condition the code signals, never on time.' }, { name: 'setInterval', message: 'R8: wait on a condition, never on time.' }] },
  },
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/*.generated.ts',
      // a stand-in TypeScript reads only while the generated versions.gen.ts is missing (ADR-0055 item 7)
      'packages/contracts/src/versions.gen.d.ts',
      'fixtures/**',
      'packages/kit/files/**',
      'playwright-report/**',
      'test-results/**',
      '.work/**',
      '.demo/**',
      '.claude/**',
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
  ...STANDARD,
  {
    // Round 3 (design-system F1): every web folder sees the icon rules as warnings, a to-do list for
    // folders that still print glyph text or odd icon sizes. The blocks below make them errors
    // where a folder is clean.
    files: ['apps/web/src/**/*.tsx'],
    rules: { 'no-restricted-syntax': ['warn', ...GLYPH_RULES, ...ICON_TEXT_RULES, ...SIZE_RULES] },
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
  {
    // ui/ is the design system itself: no glyph text and only the three icon sizes.
    files: ['apps/web/src/ui/**/*.tsx'],
    rules: { 'no-restricted-syntax': ['error', ...GLYPH_RULES, ...ICON_TEXT_RULES, ...SIZE_RULES] },
  },
  {
    // ADR-0050: only apps/web/src/live reaches a stream
    files: ['apps/web/src/**/*.ts', 'apps/web/src/**/*.tsx'],
    ignores: ['apps/web/src/live/**'],
    plugins: { flowbench: FLOWBENCH_PLUGIN },
    rules: { 'flowbench/one-stream': 'error' },
  },
);
