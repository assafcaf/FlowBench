/**
 * e2e: a dressed harness runs end to end on the engine (ADR-0035, ADR-0036), the way the app runs
 * it: the built CLI dresses a throwaway repository, the whole app (`npm run app`: Registry and its
 * Compiler, engine, Gateway, web door, in its own process) publishes the workflow and starts a run on it, and an agent
 * process (the testkit's mock ACP agent, no model) runs its turns. The workflow's scripts are
 * written for the harness contract: they accept only paths inside a run's folder and use
 * `.flowbench/bin/fb.sh` (path, config, default-branch, put) and the run's `run.env`, as dressed
 * harnesses do. The run must pass Build and end in success.
 */
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { envValue, runBindings } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { mockScript, MOCK_AGENT } from '@flowbench/testkit';
import { ROOT, commit, fb, git, sh, tmp } from './helpers.js';

/** `npm run app` as its own process; resolves with the web app's address once it says it is running. */
function app(env: Record<string, string>): Promise<{ web: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'packages/stack/src/main.ts')], { cwd: ROOT, env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...(process.env['SystemRoot'] !== undefined ? { SystemRoot: process.env['SystemRoot'] } : {}), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = new Promise<void>((r) => child.on('exit', () => r()));
  const stop = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await ended;
  };
  let out = '';
  let err = '';
  child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
      const m = /FlowBench is running at (\S+) /.exec(out);
      if (m?.[1] !== undefined) resolve({ web: m[1].replace(/\/$/, ''), stop });
    });
    child.on('exit', (code) => {
      reject(new Error(`the app ended (exit ${String(code)}) before it was running:\n${out}\n${err}`));
    });
  });
}

const WF = join(ROOT, 'tests/e2e/workflows/build-run.json');
const REQUEST = 'Add a feature flag.';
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
                `test "$(cat "$FLOWBENCH_ROOT/.work/runs/$FLOWBENCH_RUN/request.md")" = "${REQUEST}"`,
                'bash .flowbench/bin/fb.sh config test_command | bash .flowbench/bin/fb.sh put "$FLOWBENCH_RUN" notes/agent-config.md',
              ],
              write: 'outputs',
              text: '# Spec: a feature flag\n',
            },
          ],
        },
        {
          match: 'Write the code',
          turns: [{ run: ['test -s "$(bash .flowbench/bin/fb.sh path "$FLOWBENCH_RUN" build.md)"', 'test "$(git rev-parse --abbrev-ref HEAD)" != main'], write: 'outputs', text: 'export const flag = true;\n' }],
        },
      ],
      default: [{ say: 'No rule for this step.', write: false }],
    });

    const data = tmp('engine-run-data');
    const bash: Record<string, string> = process.platform === 'win32' ? { FLOWBENCH_ENGINE_BASH: process.env['FLOWBENCH_BASH'] ?? 'C:\\Program Files\\Git\\bin\\bash.exe' } : {};
    const running = await app({
      ...bash,
      FLOWBENCH_ENGINE_DATA_DIR: join(data, 'engine'),
      FLOWBENCH_GATEWAY_DATA_DIR: join(data, 'gateway'),
      FLOWBENCH_REGISTRY_DATA_DIR: join(data, 'registry'),
      FLOWBENCH_LIBRARY_DATA_DIR: join(data, 'library'),
      FLOWBENCH_ENGINE_REPOS: JSON.stringify({ shop: repo }),
      // the tool servers this engine has, by name: the picked plugin's server among them
      FLOWBENCH_ENGINE_SERVERS: JSON.stringify({ 'tickets-a-mcp': { type: 'stdio', command: 'tickets-a-mcp' }, 'tickets-b-mcp': { type: 'stdio', command: 'tickets-b-mcp', args: ['--site', 'shop'] } }),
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
    expect(picks).toEqual({ bindings: [{ capability: 'tracker', servers: ['tickets-b-mcp'] }], missing: [], wrong: [] });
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
    const files = join(data, 'engine', 'runs', runId, 'files');
    expect(readFileSync(join(files, 'request.md'), 'utf8')).toBe(REQUEST);
    expect(readFileSync(join(files, 'build.md'), 'utf8')).toBe(`# Build\ntest_command: ${TEST_COMMAND}\nbranch: flowbench/run-e2e\nspec: # Spec: a feature flag\n`);
    expect(readFileSync(join(files, 'rounds', '1.md'), 'utf8')).toBe('round 1\n');
    expect(readFileSync(join(files, 'notes', 'agent-config.md'), 'utf8')).toBe(`${TEST_COMMAND}\n`);
    expect(readFileSync(join(files, 'run.env'), 'utf8')).toBe(`run=${runId}\nrepo=shop\nbranch=flowbench/run-e2e\nbase=${base}\nbase_commit=${base}\n`);

    // the step that needs a tracker got the picked plugin's server, named for the need (mcp__tracker__*), and no other step got one
    const sessions = readFileSync(m.record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; prompt?: string; mcpServers?: unknown[] }).filter((r) => r.kind === 'prompt');
    const coder = sessions.filter((r) => r.prompt?.includes('Write the code') === true);
    expect(coder.length).toBeGreaterThan(0);
    for (const r of coder) expect(r.mcpServers).toEqual([{ name: 'tracker', command: 'tickets-b-mcp', args: ['--site', 'shop'], env: [] }]);
    for (const r of sessions.filter((x) => x.prompt?.includes('Write the code') !== true)) expect(r.mcpServers).toEqual([]);

    // every prompt names run files as the workflow wrote them: no path the platform made up (ADR-0038)
    for (const r of sessions) expect(r.prompt ?? '').not.toContain('../files');
    expect(sessions.some((r) => r.prompt?.includes(`.work/runs/${runId}/`) === true)).toBe(true);

    // the code reached the run branch; nothing of .work/ was committed; the person's checkout is as it was
    expect(git(repo, 'show', 'flowbench/run-e2e:src/feature.js')).toBe('export const flag = true;\n');
    expect(git(repo, 'log', '--name-only', '--format=', `${base}..flowbench/run-e2e`).split('\n').filter((l) => l.startsWith('.work'))).toEqual([]);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
    expect(readdirSync(repo).includes('.work')).toBe(false);
  });
});
