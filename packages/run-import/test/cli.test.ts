import { createServer, type Server } from 'node:http';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, ok, type ImportPart } from '@flowbench/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { importOldRuns, readArgs, USAGE, type ImportDeps } from '../src/cli.js';
import { nodeDeps, readRepos } from '../src/main.js';
import { importParts } from '../src/parts.js';
import { folderRun, miniFolder, studioRun, tmp, writeFolder } from './support.js';

function deps(over: Partial<ImportDeps> = {}): { d: ImportDeps; said: string[]; files: Map<string, string>; sent: ImportPart[] } {
  const said: string[] = [];
  const files = new Map<string, string>();
  const sent: ImportPart[] = [];
  const d: ImportDeps = {
    find: () => Promise.resolve({ runs: [folderRun({ dir: miniFolder({ definition: undefined }) }), studioRun({ rid: 'b1b2c3-x', record: '{' })], problems: ['x.json: broken.'] }),
    compile: () => {
      throw new Error('not used');
    },
    write: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    gateway: () =>
      Promise.resolve(
        ok((part: ImportPart) => {
          sent.push(part);
          return Promise.resolve(ok({ runId: part.runId, seq: part.from + part.events.length - 1 }));
        }),
      ),
    say: (l) => said.push(l),
    ...over,
  };
  return { d, said, files, sent };
}

describe('the import command (CONV7)', () => {
  it('CONV7: reads its arguments, refusing what it cannot use', () => {
    expect(readArgs([])).toBe(USAGE);
    expect(readArgs(['app'])).toMatch(/^Name --out/);
    expect(readArgs(['app', '--out'])).toMatch(/^--out needs a value/);
    expect(readArgs(['app', '--out', '--gateway'])).toMatch(/^--out needs a value/);
    expect(readArgs(['app', '--what'])).toMatch(/^Unknown option --what/);
    expect(readArgs(['app', 'two', '--out', 'o'])).toMatch(/^One app folder only/);
    expect(readArgs(['app', '--gateway', 'http://g/'])).toMatch(/needs --token-file/);
    expect(readArgs(['app', '--out', 'o', '--gateway', 'http://g//', '--token-file', 't'])).toEqual({ appRoot: 'app', out: 'o', gateway: 'http://g', tokenFile: 't' });
  });

  it('CONV7: bad arguments end with 2 and say why', async () => {
    const { d, said } = deps();
    expect(await importOldRuns([], {}, d)).toBe(2);
    expect(said).toEqual([USAGE]);
  });

  it('CONV7: --out writes each imported log; a run it refuses, and a record it could not read, are said and end with 1', async () => {
    const { d, said, files } = deps();
    expect(await importOldRuns(['app', '--out', 'o'], {}, d)).toBe(1);
    expect([...files.keys()]).toEqual(['o/imported-a1b2c3-20260105-1000-ab12.import.ndjson']);
    const lines = (files.get('o/imported-a1b2c3-20260105-1000-ab12.import.ndjson') ?? '').trim().split('\n');
    expect((JSON.parse(lines[0] ?? '{}') as { type: string }).type).toBe('RunImported');
    expect(said).toEqual([
      'Not read: x.json: broken.',
      expect.stringMatching(/^Imported a1b2c3-20260105-1000-ab12 as imported-a1b2c3-20260105-1000-ab12 \(\d+ things not carried, listed in the run\)\.$/),
      'Refused b1b2c3-x: b1b2c3-x: the record is not JSON.',
      '1 of 2 old runs converted.',
    ]);
  });

  it('CONV7: --gateway sends each run in parts as the person; every run sent ends with 0', async () => {
    const { d, sent, said } = deps({ find: () => Promise.resolve({ runs: [folderRun({ dir: miniFolder({ definition: undefined }) })], problems: [] }) });
    expect(await importOldRuns(['app', '--gateway', 'http://g', '--token-file', 't'], {}, d)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ runId: 'imported-a1b2c3-20260105-1000-ab12', from: 1, last: true });
    expect(said.at(-1)).toBe('1 of 1 old runs converted.');
  });

  it('CONV7: a Gateway with no import route: says so, sends nothing more, ends with 2', async () => {
    const { d, said } = deps({ gateway: () => Promise.resolve(ok(() => Promise.resolve(fail('not_found', 'no route')))) });
    expect(await importOldRuns(['app', '--gateway', 'http://g', '--token-file', 't'], {}, d)).toBe(2);
    expect(said.at(-1)).toMatch(/^This Gateway does not take imported runs/);
  });

  it('CONV7: a run imported before is said and skipped, so the command can run again', async () => {
    const { d, said } = deps({ find: () => Promise.resolve({ runs: [folderRun({ dir: miniFolder({ definition: undefined }) })], problems: [] }), gateway: () => Promise.resolve(ok(() => Promise.resolve(fail('conflict', 'That id is a run already.')))) });
    expect(await importOldRuns(['app', '--gateway', 'http://g', '--token-file', 't'], {}, d)).toBe(0);
    expect(said).toContain('Already imported: a1b2c3-20260105-1000-ab12 as imported-a1b2c3-20260105-1000-ab12.');
  });

  it('CONV7: a part the Gateway refuses, or a sign-in it refuses, is said', async () => {
    const refused = deps({ gateway: () => Promise.resolve(ok(() => Promise.resolve(fail('refused', 'not yours')))) });
    expect(await importOldRuns(['app', '--gateway', 'http://g', '--token-file', 't'], {}, refused.d)).toBe(1);
    expect(refused.said).toContain('Refused a1b2c3-20260105-1000-ab12: not yours');
    const noSign = deps({ gateway: () => Promise.resolve(fail('refused', 'bad token')) });
    expect(await importOldRuns(['app', '--gateway', 'http://g', '--token-file', 't'], {}, noSign.d)).toBe(2);
    expect(noSign.said.at(-1)).toBe('The Gateway did not sign in: bad token');
  });

  it('CONV7: parts keep to the body bound, in order, the last one marked; an event larger than one is refused', () => {
    const lines = Array.from({ length: 3 }, (_, i) => ({ type: 'ImportedLines' as const, from: i, lines: [{ at: '2026-01-05T10:00:00Z', kind: 'text' as const, text: 'x'.repeat(100) }] }));
    const r = importParts('imported-x', lines, 300);
    expect(r.ok && r.value.map((p) => [p.from, p.events.length, p.last])).toEqual([
      [1, 1, false],
      [2, 1, false],
      [3, 1, true],
    ]);
    const big = importParts('imported-x', lines, 1000);
    expect(big.ok && big.value.map((p) => [p.from, p.events.length, p.last])).toEqual([[1, 3, true]]);
    const tooBig = importParts('imported-x', lines, 100);
    expect(!tooBig.ok && tooBig.error.message).toMatch(/event 1 \(ImportedLines\) is larger than one request/);
    expect(importParts('imported-x', [])).toEqual({ ok: true, value: [] });
  });

  it('CONV7: a run whose log does not fit a request is refused, the rest go on', async () => {
    const long = Array.from({ length: 2000 }, () => JSON.stringify({ at: '2026-01-05T10:00:00Z', kind: 'text', text: 'z'.repeat(8000) })).join('\n');
    const { d, said } = deps({ find: () => Promise.resolve({ runs: [studioRun({ transcript: long, dir: miniFolder({ definition: undefined }) })], problems: [] }) });
    expect(await importOldRuns(['app', '--gateway', 'http://g', '--token-file', 't'], {}, d)).toBe(1);
    expect(said.some((l) => /is larger than one request/.test(l))).toBe(true);
  });
});

describe('the command on this machine (CONV7)', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  it('CONV7: FLOWBENCH_ENGINE_REPOS is read as the services read it', () => {
    expect(readRepos(undefined)).toEqual({ ok: true, value: {} });
    expect(readRepos(' ')).toEqual({ ok: true, value: {} });
    expect(readRepos('{"a":"/x"}')).toEqual({ ok: true, value: { a: '/x' } });
    expect(readRepos('{').ok).toBe(false);
    expect(readRepos('[]').ok).toBe(false);
    expect(readRepos('{"a":1}').ok).toBe(false);
  });

  it('CONV7: the real compiler, disk and Gateway client: writes the logs, and finds the route missing', async () => {
    const said: string[] = [];
    const d = nodeDeps({}, (l) => said.push(l));
    if (!d.ok) throw new Error(d.error.message);
    const app = tmp();
    const repo = tmp();
    writeFolder(repo, 'r1', miniFolder());
    const out = join(tmp(), 'out');
    expect(await importOldRuns([app, '--out', out], { notes: repo }, d.value)).toBe(0);
    const [name] = readdirSync(out);
    const first = JSON.parse(readFileSync(join(out, name ?? ''), 'utf8').split('\n')[0] ?? '{}') as { plan: { compiled: boolean }; repo: string };
    expect(first.plan.compiled).toBe(true);
    expect(first.repo).toBe('notes');

    // a Gateway that signs in and has no import route yet
    const asked: string[] = [];
    server = createServer((req, res) => {
      asked.push(`${req.method ?? ''} ${req.url ?? ''} ${req.headers['authorization'] ?? ''}`);
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/sign-in') res.end(JSON.stringify({ session: 's1', person: 'ana', expiresAt: '2026-12-02T10:00:00.000Z' }));
      else {
        res.statusCode = 404;
        res.end(JSON.stringify({ code: 'not_found', message: 'No such route.', retryable: false }));
      }
    });
    await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
    const a = server.address();
    const url = `http://127.0.0.1:${String(typeof a === 'object' && a !== null ? a.port : 0)}`;
    const tokenFile = join(tmp(), 'token');
    writeFileSync(tokenFile, 'secret-token\n');
    expect(await importOldRuns([app, '--gateway', url, '--token-file', tokenFile], { notes: repo }, d.value)).toBe(2);
    expect(asked).toEqual(['POST /v1/sign-in ', 'POST /v1/runs/import Bearer s1']);
    expect(said.at(-1)).toMatch(/does not take imported runs/);
    // a refused sign-in
    const bad = await d.value.gateway('http://127.0.0.1:1', tokenFile);
    expect(bad.ok).toBe(false);
  });

  it('CONV7: a compiler that cannot open is said', () => {
    const r = nodeDeps({ FLOWBENCH_COMPILER_NOPE: 'x' }, () => undefined);
    expect(!r.ok && r.error.message).toMatch(/FLOWBENCH_COMPILER_NOPE/);
  });
});
