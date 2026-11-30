/**
 * End to end over MCP: a client talks to the server on an in-memory transport and builds the
 * minimal workflow from an empty folder with tool calls only (trigger → agent step →
 * Script · pass/fail with a loop → gate → end). It validates clean, compile_preview returns the
 * files, and `flowbench compile` of the same file gives the same hash.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run } from '@flowbench/cli';
import { RUN_TOOLS, TOOLS, createServer } from '../src/index.js';
import { MINIMAL_CALLS } from './build-minimal.js';

const SKILL_EXAMPLE = new URL('../../../skills/flowbench-author/example.workflow.json', import.meta.url);

let client: Client;
let cwd: string;

async function tool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown> & { isError: boolean }> {
  const r = await client.callTool({ name, arguments: args });
  const content = r.content as Array<{ type: string; text: string }>;
  return { ...(JSON.parse(content[0]!.text) as Record<string, unknown>), isError: !!r.isError };
}

beforeAll(async () => {
  cwd = mkdtempSync(join(tmpdir(), 'fb-mcp-e2e-'));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ cwd }).connect(a);
  client = new Client({ name: 'e2e', version: '0.0.0' });
  await client.connect(b);
});

afterAll(async () => {
  await client.close();
});

describe('flowbench MCP server', () => {
  it('lists every tool with an input schema and annotations', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([...TOOLS, ...RUN_TOOLS].map((t) => t.name));
    const connect = tools.find((t) => t.name === 'connect')!;
    expect(connect.inputSchema.required).toEqual(['file', 'from', 'to']);
    expect(tools.find((t) => t.name === 'validate')!.annotations?.readOnlyHint).toBe(true);
  });

  it('rejects arguments that do not match the input schema', async () => {
    const r = await client.callTool({ name: 'add_step', arguments: { file: 'x.json', kind: 'robot', name: 'R' } });
    expect(r.isError).toBe(true);
  });

  it('builds a workflow from empty with tool calls only, and it compiles like the CLI', async () => {
    const file = 'review-loop.workflow.json';
    let last: Record<string, unknown> = {};
    for (const [name, args] of MINIMAL_CALLS) {
      last = await tool(name, { file, ...args });
      expect(last.isError, `${name}: ${String(last.error)}`).toBe(false);
    }
    expect(last).toMatchObject({ ok: true, valid: true, errors: 0, warnings: 0 });

    const v = await tool('validate', { file });
    expect(v).toMatchObject({ valid: true, diagnostics: [] });

    const p = await tool('compile_preview', { file });
    const files = (p.files as Array<{ path: string }>).map((f) => f.path);
    expect(files).toEqual(expect.arrayContaining(['payload/claude/agents/coder.md', 'payload/claude/skills/main-run/SKILL.md', 'payload/flowbench/jobs/main/code.md', 'harness.json']));

    const out: string[] = [];
    const code = run(['compile', join(cwd, file), '--out', join(cwd, 'harness'), '--json'], { out: (l) => out.push(l), err: (l) => out.push(l) });
    expect(code).toBe(0);
    expect((JSON.parse(out.join('\n')) as { hash: string }).hash).toBe(p.hash);

    const d = await tool('diff', { file, against: 'harness' });
    expect(d).toMatchObject({ ok: true, same: true });

    // The skill's example is exactly what these calls produce.
    expect(readFileSync(join(cwd, file), 'utf8')).toBe(readFileSync(SKILL_EXAMPLE, 'utf8'));
  });
});
