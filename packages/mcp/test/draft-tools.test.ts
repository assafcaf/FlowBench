/**
 * The draft tools with the real tools (docs/workflow-tools-spec.md): `DRAFT_TOOLSET` under
 * `@flowbench/workflow-tools`'s loop against an in-memory draft, and the real stdio process
 * (`src/draft-main.ts`) against a local Gateway, listed and called through an MCP client.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import { DRAFT_MOVED, READ_ONLY, runTool, type Doc, type Drafts } from '@flowbench/workflow-tools';

type Result<T> = { ok: true; value: T } | { ok: false; error: { code: 'conflict'; message: string; retryable: boolean } };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (code: 'conflict', message: string): Result<never> => ({ ok: false, error: { code, message, retryable: false } });
import { DRAFT_TOOLSET } from '../src/draft-tools.js';
import example from '../../../skills/flowbench-author/example.workflow.json' with { type: 'json' };

const MAIN = fileURLToPath(new URL('../src/draft-main.ts', import.meta.url));
const PKG = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLE: Doc = structuredClone(example) as Doc;

/** The Registry's draft rule in memory: a save from an older revision is `conflict`. */
class Mem implements Drafts {
  revision = 1;
  saves: number[] = [];
  meanwhile?: () => void;
  constructor(public doc: Doc = structuredClone(EXAMPLE)) {}
  async read(): Promise<Result<{ doc: Doc; revision: number }>> {
    const r = ok({ doc: structuredClone(this.doc), revision: this.revision });
    this.meanwhile?.();
    return r;
  }
  async save(_p: string, doc: Doc, expected: number): Promise<Result<{ revision: number }>> {
    this.saves.push(expected);
    if (expected !== this.revision) return fail('conflict', 'moved');
    this.doc = structuredClone(doc);
    this.revision += 1;
    return ok({ revision: this.revision });
  }
}

const opts = (drafts: Drafts, readOnly = false) => ({ tools: DRAFT_TOOLSET, drafts, project: 'demo', readOnly });
const ADD = { file: 'workflow.json', kind: 'end', name: 'Second end', id: 'end2' };
const stepIds = (doc: Doc): string[] => ((doc['workflows'] as Array<{ steps: Array<{ id: string }> }>)[0]?.steps ?? []).map((s) => s.id);

describe('the real tools over a shared draft', () => {
  it('describe reads the draft and saves nothing; an edit saves from the revision it read', async () => {
    const d = new Mem();
    const r = await runTool(opts(d), 'describe', { file: 'workflow.json' });
    expect(r.ok).toBe(true);
    expect(d.saves).toEqual([]);
    const e = await runTool(opts(d), 'add_step', ADD);
    expect(e).toMatchObject({ ok: true, revision: 2 });
    expect(d.saves).toEqual([1]);
    expect(stepIds(d.doc)).toContain('end2');
  });

  it('a draft someone else saved meanwhile is not overwritten, and the agent is told to describe again', async () => {
    const d = new Mem();
    d.meanwhile = () => {
      d.meanwhile = undefined;
      d.revision += 1;
    };
    expect(await runTool(opts(d), 'add_step', ADD)).toEqual({ ok: false, error: DRAFT_MOVED, code: 'conflict' });
    expect(stepIds(d.doc)).not.toContain('end2');
  });

  it('read-only refuses the real edit tools', async () => {
    const d = new Mem();
    expect(await runTool(opts(d, true), 'add_step', ADD)).toEqual({ ok: false, error: READ_ONLY });
    expect((await runTool(opts(d, true), 'validate', { file: 'workflow.json' })).ok).toBe(true);
    expect(d.saves).toEqual([]);
  });

  it('refuses a draft that is not a workflow, any other file, and leaves diff out', async () => {
    const bad = await runTool(opts(new Mem({ format: 'flowbench.workflow/v1' })), 'describe', { file: 'workflow.json' });
    expect(bad.ok).toBe(false);
    expect(String(bad['error'])).toContain('S0');
    const other = await runTool(opts(new Mem()), 'describe', { file: '/etc/hosts' });
    expect(other).toMatchObject({ ok: false, error: expect.stringContaining('workflow.json') });
    expect((await runTool(opts(new Mem()), 'diff', { file: 'workflow.json', against: 'x' })).ok).toBe(false);
    expect((await runTool(opts(new Mem()), 'get_schema', {})).ok).toBe(true);
  });
});

describe('the draft tools process (stdio)', () => {
  const servers: Server[] = [];
  const clients: Client[] = [];
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  });

  const baseEnv = (): Record<string, string> => ({ PATH: process.env['PATH'] ?? '', ...(process.env['SystemRoot'] !== undefined ? { SystemRoot: process.env['SystemRoot'] } : {}) });

  it('lists the tools through an MCP client and saves an edit through the Gateway as the person', async () => {
    const draft = { doc: structuredClone(EXAMPLE), revision: 7 };
    const seen: string[] = [];
    const gw = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        const call = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { type: string; body: { doc: Doc; expectedRevision: number } };
        seen.push(`${req.method} ${req.url} ${call.type} ${req.headers.authorization} ${req.headers['flowbench-client']}`);
        if (call.type === 'draft.save') {
          const body = call.body;
          if (body.expectedRevision !== draft.revision) {
            res.statusCode = 409;
            res.end(JSON.stringify({ code: 'conflict', message: 'moved', retryable: false }));
            return;
          }
          draft.doc = body.doc;
          draft.revision += 1;
          res.end(JSON.stringify({ project: 'demo', revision: draft.revision }));
          return;
        }
        res.end(JSON.stringify({ project: 'demo', ...draft }));
      });
    });
    servers.push(gw);
    await new Promise<void>((resolve) => gw.listen(0, '127.0.0.1', resolve));
    const addr = gw.address();
    if (addr === null || typeof addr === 'string') throw new Error('no port');
    const grant = join(mkdtempSync(join(tmpdir(), 'fb-draft-')), 'grant');
    writeFileSync(grant, 'fbg_person\n', { mode: 0o600 });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', MAIN, '--project', 'demo'],
      cwd: PKG,
      env: { ...baseEnv(), FLOWBENCH_TOOLS_GATEWAY_URL: `http://127.0.0.1:${addr.port}`, FLOWBENCH_TOOLS_GRANT_FILE: grant },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'test', version: '0' });
    clients.push(client);
    await client.connect(transport);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('describe');
    expect(names).toContain('add_step');
    expect(names).not.toContain('diff');

    const r = await client.callTool({ name: 'add_step', arguments: ADD });
    expect(r.isError).toBeFalsy();
    expect(stepIds(draft.doc)).toContain('end2');
    expect(draft.revision).toBe(8);
    expect(seen).toEqual(['POST /v1/registry draft.get Bearer fbg_person assistant-tools', 'POST /v1/registry draft.save Bearer fbg_person assistant-tools']);
  });

  it('exits 78 on a bad configuration, naming the variable and never its value', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', MAIN], { cwd: PKG, env: { ...baseEnv(), FLOWBENCH_TOOLS_GATEWAY_URL: 'http://user:hunter2@gw/path' }, encoding: 'utf8' });
    expect(r.status).toBe(78);
    expect(r.stderr).toContain('FLOWBENCH_TOOLS_GATEWAY_URL');
    expect(r.stderr).toContain('FLOWBENCH_TOOLS_PROJECT');
    expect(r.stderr).not.toContain('hunter2');
    expect(r.stdout).toBe('');
  });
});
