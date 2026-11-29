import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { WorkflowFile } from '@flowbench/schema';

export const FIXTURES = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));
export const load = (rel: string): WorkflowFile => JSON.parse(readFileSync(FIXTURES + rel, 'utf8')) as WorkflowFile;
export const padLike = () => load('pad-like/workflow.json');
/** A minimal valid file: the base of fixtures/invalid (any error fixture's sibling). */
export const mini = () => load('invalid/c2-loop-without-max-attempts.json');

export function invalidFixtures(): Array<{ rel: string; rule: string; warning: boolean }> {
  const list = (sub: string, warning: boolean) =>
    readdirSync(FIXTURES + sub)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => ({ rel: sub + f, rule: f.split('-')[0]!.toUpperCase(), warning }));
  return [...list('invalid/', false), ...list('invalid/warnings/', true)];
}
