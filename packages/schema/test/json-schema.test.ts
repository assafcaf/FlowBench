import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { workflowJsonSchema } from '../src/index.js';

describe('workflow.schema.json', () => {
  it('is up to date with zod (run `npm run schema -w @flowbench/schema` if this fails)', () => {
    const committed = readFileSync(new URL('../workflow.schema.json', import.meta.url), 'utf8');
    expect(committed).toBe(JSON.stringify(workflowJsonSchema(), null, 2) + '\n');
  });
  it('is draft 2020-12 and closed', () => {
    const s = workflowJsonSchema();
    expect(s['$schema']).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(s['additionalProperties']).toBe(false);
  });
});
