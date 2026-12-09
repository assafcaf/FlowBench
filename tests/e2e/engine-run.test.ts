/**
 * e2e: a dressed harness runs end to end on the engine (ADR-0035, ADR-0036), the way the app runs
 * it: the built CLI dresses a throwaway repository, the whole app (`npm run app`: Registry and its
 * Compiler, engine, Gateway, web door, in its own process) publishes the workflow and starts a run on it, and an agent
 * process (the testkit's mock ACP agent, no model) runs its turns. The workflow's scripts are
 * written for the harness contract: they accept only paths inside a run's folder and use
 * `.flowbench/bin/fb.sh` (path, config, default-branch, put) and the run's `run.env`, as dressed
 * harnesses do. The run must pass Build and end in success.
 */
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { envValue, runBindings } from '@flowbench/core';
import { RunFold } from '@flowbench/run-view';
import type { WorkflowFile } from '@flowbench/schema';
import { mockScript, MOCK_AGENT, MOCK_MCP, startMockMcp } from '@flowbench/testkit';
import { app } from './app-process.js';
import { ROOT, commit, fb, git, sh, tmp } from './helpers.js';

const WF = join(ROOT, 'tests/e2e/workflows/build-run.json');
const REQUEST = 'Add a feature flag.';
// an agent knows its run only from its prompt, which names the run's files as the workflow wrote them (ADR-0038):
// no FLOWBENCH_ variable reaches it (WEB19)
const RUN_OF_PROMPT = 'RUN="$(printf %s "$FB_MOCK_PROMPT" | sed -n \'s|.*\\.work/runs/\\([^/]*\\)/.*|\\1|p\' | head -n 1)"; test -n "$RUN"';
const TEST_COMMAND = 'test -s src/feature.js';
/** The tracker this repository picks, of the two the workflow's Library offers. */
const TRACKER = 'tickets-b';

const stops: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const s of stops.splice(0)) await s();
});

interface Ev {
  seq: number;
  type: string;
  [k: string]: unknown;
}

/** The run's events as the web door streams them, answering each gate with its first answer, until the run ends. */
async function follow(web: string, runId: string): Promise<Ev[]> {
  const headers = { 'flowbench-client': 'web', 'content-type': 'application/json' };
  const evs: Ev[] = [];
  let keys = 0;
  for (;;) {
    const s = await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}/stream?after=${String(evs.at(-1)?.seq ?? 0)}`, { headers });
    const reader = s.body?.getReader();
    if (reader === undefined) throw new Error('the door gave no stream');
    let text = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += new TextDecoder().decode(chunk.value);
      const parts = text.split('\n\n');
      text = parts.pop() ?? '';
      for (const p of parts) {
        const data = p.split('\n').find((l) => l.startsWith('data: '));
        if (data === undefined) continue;
        const e = JSON.parse(data.slice(6)) as Ev;
        evs.push(e);
        if (e.type === 'AskedPerson') {
          const answers = e['answers'] as string[];
          const r = await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}/commands`, { method: 'POST', headers: { ...headers, 'idempotency-key': `k-answer-${String(++keys)}` }, body: JSON.stringify({ type: 'answer', body: { item: e['item'], answer: answers[0] } }) });
          expect(r.status, await r.clone().text()).toBe(200);
        }
        if (e.type === 'RunEnded') {
          await reader.cancel();
          return evs;
        }
      }
    }
  }
}

describe('a dressed harness runs end to end on the engine', { timeout: 180_000 }, () => {
  it('start inputs reach their file, scripts get run paths as written, fb.sh answers in the run, and Build passes', async () => {
    // a repository dressed with the workflow and committed, as the person's own
    const repo = tmp('engine-run-repo');
    sh(repo, 'git', ['init', '-q', '-b', 'main']);
    git(repo, 'config', 'user.name', 'e2e');
    git(repo, 'config', 'user.email', 'e2e@example.invalid');
    commit(repo, 'start');
    const dressed = fb('dress', WF, repo, '--apply', '--set', `test_command=${TEST_COMMAND}`, '--set', `use_tracker=${TRACKER}`);
    expect(dressed.code, dressed.out + dressed.err).toBe(0);
    const base = commit(repo, 'dress with build-run');

    // the agent: each turn does as a careful agent does, with its own shell and the harness's fb.sh
    const m = mockScript({
      rules: [
        {
          match: 'Write the spec',
          turns: [
            {
              run: [
                '! env | grep -q "^FLOWBENCH_"',
                `${RUN_OF_PROMPT}; test "$(cat ".work/runs/$RUN/request.md")" = "${REQUEST}"`,
                `${RUN_OF_PROMPT}; bash .flowbench/bin/fb.sh config test_command | bash .flowbench/bin/fb.sh put "$RUN" notes/agent-config.md`,
              ],
              write: 'outputs',
              text: '# Spec: a feature flag\n',
            },
          ],
        },
        {
          match: 'Write the code',
          // it also leaves a note it never commits in the run checkout, which fb.sh path names: the person commits it from the run page (ADR-0048 item 6)
          turns: [{ run: [`${RUN_OF_PROMPT}; test -s "$(bash .flowbench/bin/fb.sh path "$RUN" build.md)"`, 'test "$(git rev-parse --abbrev-ref HEAD)" != main', `${RUN_OF_PROMPT}; f="$(bash .flowbench/bin/fb.sh path "$RUN" x)"; echo left > "\${f%/.work/runs/*}/left-note.md"`], write: 'outputs', text: 'export const flag = true;\n' }],
        },
      ],
      default: [{ say: 'No rule for this step.', write: false }],
    });

    const data = tmp('engine-run-data');
    // the picked plugin's server program, on this machine: the engine admits a run only when it is
    // there (ADR-0046) and lists its tools when the engine connects to it (P7-3); the mock agent never starts it
    const bin = join(data, 'bin');
    mkdirSync(bin, { recursive: true });
    const server = join(bin, process.platform === 'win32' ? 'tickets-b-mcp.cmd' : 'tickets-b-mcp');
    writeFileSync(server, process.platform === 'win32' ? `@"${process.execPath}" "${MOCK_MCP}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${MOCK_MCP}" "$@"\n`);
    chmodSync(server, 0o755);
    const bash: Record<string, string> = process.platform === 'win32' ? { FLOWBENCH_ENGINE_BASH: process.env['FLOWBENCH_BASH'] ?? 'C:\\Program Files\\Git\\bin\\bash.exe' } : {};
    const running = await app({
      ...bash,
      FLOWBENCH_ENGINE_DATA_DIR: join(data, 'engine'),
      FLOWBENCH_GATEWAY_DATA_DIR: join(data, 'gateway'),
      FLOWBENCH_REGISTRY_DATA_DIR: join(data, 'registry'),
      FLOWBENCH_LIBRARY_DATA_DIR: join(data, 'library'),
      FLOWBENCH_ENGINE_REPOS: JSON.stringify({ shop: repo }),
      // the tool servers this engine has, by name: the picked plugin's server among them
      FLOWBENCH_ENGINE_SERVERS: JSON.stringify({ 'tickets-a-mcp': { type: 'stdio', command: 'tickets-a-mcp' }, 'tickets-b-mcp': { type: 'stdio', command: server, args: ['--site', 'shop'] } }),
      FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [MOCK_AGENT], env: { FB_MOCK_SCRIPT: m.path } }),
      FLOWBENCH_WEB_PORT: '0',
      FLOWBENCH_CLAUDE: 'off',
    });
    stops.push(running.stop);
    const web = running.web;
    const headers = { 'flowbench-client': 'web', 'content-type': 'application/json' };

    // published as a person publishes it: the Registry's Compiler makes its run plan
    const made = await fetch(`${web}/__flowbench/gateway/v1/registry`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'k-create' }, body: JSON.stringify({ type: 'project.create', v: 1, body: { project: 'build-run', name: 'Build run', doc: JSON.parse(readFileSync(WF, 'utf8')) as unknown, note: '' } }) });
    expect(made.status, await made.clone().text()).toBe(200);
    // the start binds each need to the plugin the repository picks, as the Run dialog reads it from config.env
    const config = readFileSync(join(repo, '.flowbench/config.env'), 'utf8');
    const picks = runBindings(JSON.parse(readFileSync(WF, 'utf8')) as WorkflowFile, (k) => envValue(config, k));
    expect(picks).toEqual({ bindings: [{ capability: 'tracker', servers: ['tickets-b-mcp'], plugin: 'tickets-b' }], missing: [], wrong: [] });
    const started = await fetch(`${web}/__flowbench/gateway/v1/runs`, {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': 'k-start' },
      body: JSON.stringify({ project: 'build-run', version: 1, place: { repo: 'shop', base, branch: 'flowbench/run-e2e' }, bindings: picks.bindings, inputs: { request: REQUEST }, params: { test_command: TEST_COMMAND } }),
    });
    expect(started.status, await started.clone().text()).toBe(200);
    const { runId } = (await started.json()) as { runId: string };

    const evs = await follow(web, runId);
    const ended = evs.find((e) => e.type === 'RunEnded');
    const halts = evs.filter((e) => e.type === 'Halted').map((e) => `${String(e['inst'])}: ${String(e['why'])}`);
    expect(halts).toEqual([]);
    expect(ended?.['result']).toBe('success');

    // every step ran, Build's own included
    const done = new Set(evs.filter((e) => e.type === 'InstanceDone').map((e) => String(e['inst'])));
    for (const inst of ['main:start', 'main:spec', 'main:approve', 'main:build', 'main:done']) expect(done, inst).toContain(inst);
    expect([...done].filter((i) => i.includes('prepare') || i.includes('code') || i.includes('tests'))).toHaveLength(3);

    // the script got its arguments as the plan gave them: run paths, not rewritten
    const prepare = evs.find((e) => e.type === 'EffectRequested' && (e['input'] as { kind: string; script?: string }).script === 'task-build');
    expect((prepare?.['input'] as { args: string[] }).args).toEqual([`.work/runs/${runId}/spec.md`, `.work/runs/${runId}/build.md`]);

    // what the run wrote is in its own files: the start input, the script's report, what fb.sh put
    // an operator finds the run's folder in what the engine says of the run (ADR-0049): an opaque name, no run id in it
    const summary = (await (await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}`, { headers })).json()) as { engine: { folder?: string } | null };
    const folder = summary.engine?.folder ?? '';
    expect(folder.startsWith(join(data, 'engine', 'places'))).toBe(true);
    expect(folder.split('/')).not.toContain(runId);
    const files = join(folder, 'checkout', '.work', 'runs', runId);
    expect(readFileSync(join(files, 'request.md'), 'utf8')).toBe(REQUEST);
    expect(readFileSync(join(files, 'build.md'), 'utf8')).toBe(`# Build\ntest_command: ${TEST_COMMAND}\nbranch: flowbench/run-e2e\nspec: # Spec: a feature flag\n`);
    expect(readFileSync(join(files, 'rounds', '1.md'), 'utf8')).toBe('round 1\n');
    expect(readFileSync(join(files, 'notes', 'agent-config.md'), 'utf8')).toBe(`${TEST_COMMAND}\n`);
    expect(readFileSync(join(files, 'run.env'), 'utf8')).toBe(`run=${runId}\nrepo=shop\nbranch=flowbench/run-e2e\nbase=${base}\nbase_commit=${base}\nbase_branch=\n`);

    // the step that needs a tracker got the picked plugin's server, named for the need (mcp__tracker__*), and no other step got one
    const sessions = readFileSync(m.record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; prompt?: string; mcpServers?: unknown[] }).filter((r) => r.kind === 'prompt');
    const coder = sessions.filter((r) => r.prompt?.includes('Write the code') === true);
    expect(coder.length).toBeGreaterThan(0);
    for (const r of coder) expect(r.mcpServers).toEqual([{ name: 'tracker', command: server, args: ['--site', 'shop'], env: [] }]);
    for (const r of sessions.filter((x) => x.prompt?.includes('Write the code') !== true)) expect(r.mcpServers).toEqual([]);

    // every prompt names run files as the workflow wrote them: no path the platform made up (ADR-0038)
    for (const r of sessions) expect(r.prompt ?? '').not.toContain('../files');
    expect(sessions.some((r) => r.prompt?.includes(`.work/runs/${runId}/`) === true)).toBe(true);

    // the code reached the run branch; nothing of .work/ was committed; the person's checkout is as it was
    expect(git(repo, 'show', 'flowbench/run-e2e:src/feature.js')).toBe('export const flag = true;\n');
    expect(git(repo, 'log', '--name-only', '--format=', `${base}..flowbench/run-e2e`).split('\n').filter((l) => l.startsWith('.work'))).toEqual([]);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
    expect(readdirSync(repo).includes('.work')).toBe(false);
    // ADR-0048: the run never wrote the person's repository: main where it was, nothing staged or changed
    expect(git(repo, 'rev-parse', 'main').trim()).toBe(base);
    expect(git(repo, 'status', '--porcelain=v1', '--untracked-files=all')).toBe('');

    // the note the run left is the person's to commit: one fact after the end, and the run stays ended (QA P10-1, P11-1)
    const reading = evs.filter((e) => e.type === 'EffectDone' && (e['result'] as { kind: string }).kind === 'work').map((e) => e['result'] as { files?: string[]; author?: unknown }).at(-1);
    expect(reading?.files).toEqual(['left-note.md']);
    expect(reading?.author).toEqual({ name: 'e2e', email: 'e2e@example.invalid' });
    const committed = await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}/commands`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'k-commit' }, body: JSON.stringify({ type: 'commitWork', body: { message: REQUEST } }) });
    expect(committed.status, await committed.clone().text()).toBe(200);
    // the author is the person, as their repository names them; the committer is FlowBench, with no address made up
    expect(git(repo, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%s', 'flowbench/run-e2e').trim()).toBe(`e2e <e2e@example.invalid>|FlowBench <noreply@flowbench.invalid>|${REQUEST}`);
    expect(git(repo, 'show', '--name-only', '--format=', 'flowbench/run-e2e').trim()).toBe('left-note.md');
    // one status, from the engine's API and from the page's fold of the same log
    const after = (await (await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}`, { headers })).json()) as { engine: { status: string } | null };
    expect(after.engine?.status).toBe('ended');
    const log = (await (await fetch(`${web}/__flowbench/gateway/v1/runs/${runId}/events?after=0&limit=1000`, { headers })).json()) as { events: unknown[] };
    const fold = new RunFold();
    for (const line of log.events) fold.apply(line);
    const run = fold.summary();
    expect(run.engineStatus).toBe(after.engine?.status);
    expect(run.state).toBe('done');
    expect(run.uncommitted).toBeUndefined();
    expect(run.committed).toMatchObject({ message: REQUEST });
    expect(log.events.at(-1)).toMatchObject({ type: 'WorkCommitted', message: REQUEST });
  });

  it('a Library plugin\'s server needs no engine configuration: the plan names its missing secret, a wrong token is refused before the run, and once it is right the turn gets the server (ADR-0047, QA P5-6, P7-3)', async () => {
    // the picked tracker is an HTTP server with a token, defined only in the workflow's Library
    const doc = JSON.parse(readFileSync(WF, 'utf8')) as WorkflowFile;
    const tracker = await startMockMcp({ token: 's3cr3t-token' });
    stops.push(tracker.stop);
    const URL_ = tracker.url;
    for (const p of doc.library.plugins ?? []) if (p.name === TRACKER) p.servers = [{ name: 'tickets-b-mcp', transport: 'http', url: URL_, headers: { Authorization: 'Bearer ${TICKETS_TOKEN}' } }];
    const wf = join(tmp('library-server-wf'), 'workflow.json');
    writeFileSync(wf, JSON.stringify(doc));
    const repo = tmp('library-server-repo');
    sh(repo, 'git', ['init', '-q', '-b', 'main']);
    git(repo, 'config', 'user.name', 'e2e');
    git(repo, 'config', 'user.email', 'e2e@example.invalid');
    commit(repo, 'start');
    const dressed = fb('dress', wf, repo, '--apply', '--set', `test_command=${TEST_COMMAND}`, '--set', `use_tracker=${TRACKER}`);
    expect(dressed.code, dressed.out + dressed.err).toBe(0);
    commit(repo, 'dress');

    const m = mockScript({
      rules: [
        { match: 'Write the spec', turns: [{ write: 'outputs', text: '# Spec\n' }] },
        { match: 'Write the code', turns: [{ write: 'outputs', text: 'export const flag = true;\n' }] },
      ],
      default: [{ say: 'No rule for this step.', write: false }],
    });
    const data = tmp('library-server-data');
    const bash: Record<string, string> = process.platform === 'win32' ? { FLOWBENCH_ENGINE_BASH: process.env['FLOWBENCH_BASH'] ?? 'C:\\Program Files\\Git\\bin\\bash.exe' } : {};
    // no FLOWBENCH_ENGINE_SERVERS and no TICKETS_TOKEN: the engine knows nothing of the plugin but its pinned definition
    const running = await app({
      ...bash,
      FLOWBENCH_ENGINE_DATA_DIR: join(data, 'engine'),
      FLOWBENCH_GATEWAY_DATA_DIR: join(data, 'gateway'),
      FLOWBENCH_REGISTRY_DATA_DIR: join(data, 'registry'),
      FLOWBENCH_LIBRARY_DATA_DIR: join(data, 'library'),
      FLOWBENCH_ENGINE_REPOS: JSON.stringify({ shop: repo }),
      FLOWBENCH_ENGINE_AGENT: JSON.stringify({ command: process.execPath, args: [MOCK_AGENT], env: { FB_MOCK_SCRIPT: m.path } }),
      FLOWBENCH_WEB_PORT: '0',
      // the studio is on: it is the Run dialog's planner (its Claude panel is never asked here)
    });
    stops.push(running.stop);
    const web = running.web;
    const headers = { 'flowbench-client': 'web', 'content-type': 'application/json' };
    // Settings › Runs' Services read the Gateway's readiness through the door: every service named, with the contracts it speaks (ADR-0055)
    const readyz = await fetch(`${web}/__flowbench/gateway/readyz`, { headers: { 'flowbench-client': 'web' } });
    const said = (await readyz.json()) as { ready?: boolean; checks?: Array<{ name: string; ok: boolean }>; contracts?: string[] };
    expect(said.checks?.map((c) => c.name)).toContain('engine');
    expect(said.contracts?.some((c) => c.startsWith('gateway/'))).toBe(true);
    const made = await fetch(`${web}/__flowbench/gateway/v1/registry`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'k-create-lib' }, body: JSON.stringify({ type: 'project.create', v: 1, body: { project: 'lib-server', name: 'Library server', doc, note: '' } }) });
    expect(made.status, await made.clone().text()).toBe(200);

    interface Plan { ok: boolean; token: string; steps: Array<{ stage: string; state: string; text: string; output?: string }> }
    const planOf = async (): Promise<Plan> => {
      const r = await fetch(`${web}/__flowbench/gateway/v1/launch/launch/plan`, { method: 'POST', headers, body: JSON.stringify({ project: 'lib-server', workflow: 'main', version: 1, doc, folder: repo }) });
      const text = await r.text();
      expect(r.status, text).toBe(200);
      return (JSON.parse(text) as { plan: Plan }).plan;
    };
    // the token is missing: the plan says so, by name, and offers no start
    const before = await planOf();
    expect(before.ok).toBe(false);
    expect(before.steps.filter((x) => x.state === 'failed').map((x) => `${x.text}\n${x.output ?? ''}`).join('\n')).toContain('TICKETS_TOKEN');

    const setToken = async (value: string): Promise<void> => {
      const put = await fetch(`${web}/__flowbench/gateway/v1/engine/setup/secrets/TICKETS_TOKEN`, { method: 'PUT', headers, body: JSON.stringify({ value }) });
      expect(put.status, await put.clone().text()).toBe(200);
    };
    // a wrong token: the server answers 401 when the engine connects to it, so the run is refused before it starts (P7-3)
    await setToken('old-token');
    const stale = await planOf();
    const refused = await fetch(`${web}/__flowbench/gateway/v1/launch/launch`, { method: 'POST', headers, body: JSON.stringify({ token: stale.token, inputs: { request: REQUEST } }) });
    const no = (await refused.json()) as { ok: boolean; error?: string };
    expect(no.ok).toBe(false);
    expect(no.error).toContain('The tool server "tickets-b-mcp" (the run\'s tracker) needs a sign-in: it answers HTTP 401');

    // the person sets it right in Settings › Runs; the next plan is clear, and the run starts
    await setToken('s3cr3t-token');
    const after = await planOf();
    expect(after.steps.filter((x) => x.state === 'failed')).toEqual([]);
    expect(after.ok).toBe(true);
    const launched = await fetch(`${web}/__flowbench/gateway/v1/launch/launch`, { method: 'POST', headers, body: JSON.stringify({ token: after.token, inputs: { request: REQUEST } }) });
    const out = (await launched.json()) as { ok: boolean; rid?: string; error?: string };
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const evs = await follow(web, String(out.rid));
    expect(evs.find((e) => e.type === 'RunEnded')?.['result']).toBe('success');

    // the coder's turn got the Library's server, its token filled by the engine, named for the need
    const sessions = readFileSync(m.record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; prompt?: string; mcpServers?: unknown[] }).filter((r) => r.kind === 'prompt');
    const coder = sessions.filter((r) => r.prompt?.includes('Write the code') === true);
    expect(coder.length).toBeGreaterThan(0);
    for (const r of coder) expect(r.mcpServers).toEqual([{ type: 'http', name: 'tracker', url: URL_, headers: [{ name: 'Authorization', value: 'Bearer s3cr3t-token' }] }]);
  });
});

