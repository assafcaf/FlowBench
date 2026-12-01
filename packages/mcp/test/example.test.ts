/** The product's example (examples/pad-like, shown by the app and the MCP `example` tool) and the
 *  golden test fixture (fixtures/pad-like) are separate files. For now they hold the same workflow;
 *  when the example is meant to move on, drop this test. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p: string): unknown => JSON.parse(readFileSync(join(root, p), 'utf8'));

describe('the PAD-like example', () => {
  it('equals the golden fixture', () => {
    expect(read('examples/pad-like/workflow.json')).toEqual(read('fixtures/pad-like/workflow.json'));
  });
});
