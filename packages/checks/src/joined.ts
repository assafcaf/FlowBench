/**
 * A package under the standard is under every code rule, not only some: its tsconfig extends the
 * strictest one (R1), the strict lint covers its files (R2), its coverage thresholds are the
 * standard's (R9), and its tests have the repo's one hang-only limit (R8). Pure: the caller reads
 * the three files and passes their text in.
 */
import type { Finding } from './findings.js';

/**
 * R8, assumption C6: the one test limit every package's vitest config defines, word for word, and
 * spreads into `test`. It only catches a hang: no test passes or fails by speed. A config can't
 * import it from one shared root file (a relative import never leaves its package, A3), so each
 * holds this exact line, and a package with numbers of its own is refused.
 */
export const HANG_ONLY_LINE = "const HANG_ONLY = process.platform === 'win32' ? { testTimeout: 120_000, hookTimeout: 120_000 } : { testTimeout: 30_000, hookTimeout: 30_000 };";

/** True when the config defines HANG_ONLY_LINE, spreads it, and sets no test or hook limit of its own. */
function holdsHangOnly(config: string): boolean {
  const text = config.replace(/\s+/g, ' ');
  if (!text.includes(HANG_ONLY_LINE)) return false;
  const rest = text.replace(HANG_ONLY_LINE, '');
  return /\.\.\.HANG_ONLY\b/.test(rest) && !/\b(testTimeout|hookTimeout)\b/.test(rest);
}

export interface JoinedFiles {
  tsconfig: string | undefined;
  vitestConfig: string | undefined;
  eslintConfig: string;
}

export function checkJoined(dir: string, f: JoinedFiles): Finding[] {
  const out: Finding[] = [];
  if (f.tsconfig === undefined || !/"extends"\s*:\s*"\.\.\/\.\.\/tsconfig\.strict\.json"/.test(f.tsconfig)) {
    out.push({ rule: 'R1', where: `${dir}/tsconfig.json`, message: 'does not extend ../../tsconfig.strict.json. A standard package compiles under the strictest settings.' });
  }
  if (!f.eslintConfig.includes(`'${dir}/**/*.ts'`)) {
    out.push({ rule: 'R2', where: 'eslint.config.js', message: `does not list '${dir}/**/*.ts' in STANDARD_FILES. A standard package is linted with the strict rules.` });
  }
  if (f.vitestConfig === undefined || !/thresholds:\s*\{\s*lines:\s*95,\s*branches:\s*90,\s*functions:\s*95,\s*statements:\s*95\s*\}/.test(f.vitestConfig)) {
    out.push({ rule: 'R9', where: `${dir}/vitest.config.ts`, message: 'does not hold coverage to { lines: 95, branches: 90, functions: 95, statements: 95 }.' });
  }
  if (f.vitestConfig === undefined || !holdsHangOnly(f.vitestConfig)) {
    out.push({ rule: 'R8', where: `${dir}/vitest.config.ts`, message: `does not have the repo's one hang-only test limit. Add the line \`${HANG_ONLY_LINE}\`, spread \`...HANG_ONLY\` into \`test\`, and set no testTimeout or hookTimeout of its own.` });
  }
  return out;
}
