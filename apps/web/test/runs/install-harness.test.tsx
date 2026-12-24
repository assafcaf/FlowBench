/**
 * Install harness (part 2b) in the page: the call goes through the Gateway's door to the launcher,
 * and what came back says where the harness went, that nothing new was needed, or why nothing was
 * installed.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { installHarness } from '../../src/runs/api';
import { Outcome, WayOfWorking } from '../../src/versions/InstallHarness';

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const ANSWER = { ok: true, branch: 'flowbench/install-p1-mini-v3', commit: 'abcdef1234567890abcdef1234567890abcdef12', made: true, harness: { name: 'mini', version: '0.1.0', hash: 'x' }, files: [], conflicts: [], blockers: [] };

describe('Install harness (part 2b)', () => {
  it('asks the launcher through the Gateway door, as the web client, with the version, the folder and the author', async () => {
    const seen: Array<{ url: string; client: string | null; body: unknown }> = [];
    const f = (async (u: string, init?: RequestInit) => {
      seen.push({ url: u, client: new Headers(init?.headers).get('flowbench-client'), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true, install: ANSWER }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const a = await installHarness({ project: 'p1', version: 3, folder: '/repos/shop', author: { name: 'Dana', email: 'dana@example.invalid' } }, f);
    expect(a).toEqual(ANSWER);
    expect(seen).toEqual([{ url: '/__flowbench/gateway/v1/launch/install', client: 'web', body: { project: 'p1', version: 3, folder: '/repos/shop', author: { name: 'Dana', email: 'dana@example.invalid' } } }]);
  });

  it('sends the suggested way of working only when it is asked for, off by default', async () => {
    const bodies: unknown[] = [];
    const f = (async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ ok: true, install: ANSWER }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    await installHarness({ project: 'p1', version: 3, folder: '/repos/shop', wayOfWorking: 'skill' }, f);
    expect(bodies).toEqual([{ project: 'p1', version: 3, folder: '/repos/shop', wayOfWorking: 'skill' }]);
    const off = renderToStaticMarkup(<WayOfWorking on={false} disabled={false} onChange={() => undefined} />);
    expect(off).toContain('Add a suggested way of working');
    expect(off).not.toContain('checked');
    expect(renderToStaticMarkup(<WayOfWorking on disabled={false} onChange={() => undefined} />)).toContain('checked');
  });

  it('says where it went, that nothing new was needed, or why nothing was installed', () => {
    expect(decode(renderToStaticMarkup(<Outcome a={ANSWER} />))).toContain('Installed on <code>flowbench/install-p1-mini-v3</code> at <code>abcdef1</code>. Merge it when you want the harness.');
    expect(decode(renderToStaticMarkup(<Outcome a={{ ...ANSWER, made: false }} />))).toContain('Already installed on <code>flowbench/install-p1-mini-v3</code> at <code>abcdef1</code>: nothing new to commit.');
    const no = decode(renderToStaticMarkup(<Outcome a={{ ...ANSWER, ok: false, blockers: ['This branch holds the installed harness of another workflow.'], conflicts: [{ path: 'CLAUDE.md', reason: 'a file of yours' }] }} />));
    expect(no).toContain('Nothing was installed.');
    expect(no).toContain('This branch holds the installed harness of another workflow.');
    expect(no).toContain('<code>CLAUDE.md</code> is a file of yours where the harness puts its own');
  });
});
