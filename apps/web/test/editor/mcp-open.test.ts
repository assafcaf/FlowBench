/**
 * The web app opens a workflow the MCP server wrote: skills/flowbench-author/example.workflow.json
 * is byte for byte what the scripted MCP build produces (packages/mcp/test/e2e.test.ts). Open…
 * reads it with no problems, the canvas draws every block (laid out, since the MCP leaves
 * positions to Tidy up), and saving it again gives the same bytes.
 */
import { asShown } from '../../src/store/names';
import { validate } from '@flowbench/core';
import { describe, expect, it } from 'vitest';
import { buildFlow, layoutOverlaps, positionsOf } from '../../src/canvas/derive';
import { docText, readFile } from '../../src/store/persist';
import built from '../../../../skills/flowbench-author/example.workflow.json';

const TEXT = JSON.stringify(built, null, 2) + '\n';

describe('Open… a workflow built by the MCP server', () => {
  it('loads with no problems, draws every block and saves the same bytes', async () => {
    const file = { name: 'review-loop.workflow.json', text: async () => TEXT } as unknown as File;
    const r = await readFile(file);
    if (!r.ok) throw new Error(r.message);
    expect(r.problems).toBe(0);
    expect(validate(r.doc)).toEqual([]);
    const wf = asShown(r.doc).workflows.find((w) => w.id === r.doc.root)!;
    const { nodes, edges } = buildFlow(r.doc, wf.id, []);
    expect(nodes.map((n) => n.id).sort()).toEqual(wf.steps.map((s) => s.id).sort());
    expect(edges).toHaveLength(wf.connections.length);
    const pos = positionsOf(wf);
    expect(Object.keys(pos).sort()).toEqual(wf.steps.map((s) => s.id).sort());
    expect(layoutOverlaps(wf, pos)).toBe(false);
    expect(docText(r.doc)).toBe(TEXT);
  });
});
