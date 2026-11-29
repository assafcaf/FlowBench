import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const FIXTURES = fileURLToPath(new URL('../../../fixtures/', import.meta.url));
export const readJson = (rel: string): unknown => JSON.parse(readFileSync(FIXTURES + rel, 'utf8'));
/** fixtures/invalid/*.json (errors) and fixtures/invalid/warnings/*.json, with the rule id from the name. */
export function invalidFixtures(): Array<{ rel: string; rule: string; warning: boolean }> {
  const list = (sub: string, warning: boolean) =>
    readdirSync(FIXTURES + sub)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => ({ rel: sub + f, rule: f.split('-')[0]!.toUpperCase(), warning }));
  return [...list('invalid/', false), ...list('invalid/warnings/', true)];
}
