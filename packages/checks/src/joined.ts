/**
 * A package under the standard is under every code rule, not only some: its tsconfig extends the
 * strictest one (R1), the strict lint covers its files (R2), and its coverage thresholds are the
 * standard's (R9). Pure: the caller reads the three files and passes their text in.
 */
import type { Finding } from './findings.js';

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
  return out;
}
