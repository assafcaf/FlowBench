import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { must } from './must.js';

export const FIXTURES = fileURLToPath(new URL('../../../fixtures/', import.meta.url));
export const readJson = (rel: string): unknown => JSON.parse(readFileSync(FIXTURES + rel, 'utf8'));
/** fixtures/invalid/*.json (errors) and fixtures/invalid/warnings/*.json, with the rule id from the name. */
export function invalidFixtures(): Array<{ rel: string; rule: string; warning: boolean }> {
  const list = (sub: string, warning: boolean) =>
    readdirSync(FIXTURES + sub)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => ({ rel: sub + f, rule: must(f.split('-')[0], 'f.split(\'-\')[0]').toUpperCase(), warning }));
  return [...list('invalid/', false), ...list('invalid/warnings/', true)];
}
