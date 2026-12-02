/**
 * The platform's run engine (drive.ts, docs/engine.md): the app walks the run plan itself, each agent step is
 * its own session, and the person talks to that session directly. Real compiler, dresser and fb.sh
 * in a temp git repo; the ACP agent is an in-process fake that follows a script per prompt.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agent as agentApp, methods, type ClientApp, type ContentBlock } from '@agentclientprotocol/sdk';
import type { WorkflowFile } from '@flowbench/schema';
import { afterAll, describe, expect, it } from 'vitest';
import { agentOf, configStore, createLauncher, createRunManager, realPath, type RunEvent } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-drive-')));
afterAll(() => {
  try {
    rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    /* Windows may still hold a worktree folder: the temp folder is left */
  }
});

/** examples/dogfood/mini.workflow.json: write a note, a person approves it (reject sends it back, twice at most). */
const MINI = {
  format: 'flowbench.workflow/v1',
  harness: { name: 'mini', version: '0.1.0', description: 'Write a note and ask a person to approve it.' },
  params: [],
  library: {
    agents: [{ name: 'writer', description: 'Writes a short note', system: 'You write one short note of two sentences. Nothing else.', model: 'haiku', tools: ['Read', 'Write'] }],
    skills: [],
    rules: [],
    artifacts: [
      { name: 'request', description: 'What the note is about', format: 'markdown' },
      { name: 'note', description: 'The note', format: 'markdown', path: '.work/runs/{run}/note.md' },
    ],
    scripts: [],
  },
  workflows: [
    {
      id: 'main',
      name: 'Mini',
      description: 'Write a note and approve it.',
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: 'mini', outputs: [{ name: 'request', artifact: 'request' }] },
        { id: 'write', kind: 'agent', name: 'Write note', agent: 'writer', task: 'Write a two-sentence note about the request.', inputs: [{ name: 'request', artifact: 'request' }], outputs: [{ name: 'note', artifact: 'note' }] },
        { id: 'ok', kind: 'gate', name: 'Approve note', question: 'Keep this note?', inputs: [{ name: 'note', artifact: 'note' }] },
        { id: 'done', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'note', artifact: 'note' }] },
      ],
      connections: [
        { id: 'c1', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'write', port: 'request' } },
        { id: 'c2', kind: 'handoff', from: { step: 'write', port: 'note' }, to: { step: 'ok', port: 'note' } },
        { id: 'c3', kind: 'handoff', from: { step: 'ok', port: 'approve' }, to: { step: 'done', port: 'note' } },
        { id: 'c4', kind: 'loop', from: { step: 'ok', port: 'reject' }, to: { step: 'write', port: 'request' }, maxAttempts: 2 },
      ],
    },
  ],
  root: 'main',
} as unknown as WorkflowFile;

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
let n = 0;
function repo(): string {
  const d = join(TMP, `repo${++n}`);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'README.md'), '# A repo\n');
  sh(d, 'init', '-q');
  sh(d, 'symbolic-ref', 'HEAD', 'refs/heads/main'); // git 2.23 has no init -b
  sh(d, 'config', 'user.name', 'Test');
  sh(d, 'config', 'user.email', 'test@local');
  sh(d, 'add', '-A');
  sh(d, 'commit', '-q', '-m', 'init');
  return d;
}

interface Turn {
  session: string;
  text: string;
  say: (t: string) => Promise<void>;
  /** Raw session updates (a thought, a plan), as any ACP agent sends them. */
  update: (u: Record<string, unknown>) => Promise<void>;
  /** Writes a file in the session's folder. */
  write: (path: string, body: string) => void;
}

/** An ACP agent that takes mid-turn messages; each prompt runs the next scripted turn (default: ends with a DONE report). */
function fakeAgent() {
  const self = {
    sessions: [] as Array<{ id: string; cwd: string; meta: unknown }>,
    resumed: [] as string[],
    prompts: [] as Array<{ session: string; text: string }>,
    steered: [] as string[],
    /** A scripted turn; it may end with another stop reason than end_turn. */
    turns: [] as Array<(t: Turn) => Promise<void | 'refusal'>>,
    connect: undefined as never,
  };
  const cwdOf = new Map<string, string>();
  let running = 0;
  const app = agentApp({ name: 'fake-claude' })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, systemPrompt: {} } }, authMethods: [], _meta: { steering: { supported: true } } }))
    .onRequest('_session/steering' as never, ((p: unknown) => p) as never, (({ params }: { params: { prompt: Array<{ text: string }> } }) => {
      if (!running) return { outcome: 'promptRequired', reason: 'noRunningTurn' };
      self.steered.push(params.prompt[0]!.text);
      return { outcome: 'injected' };
    }) as never)
    .onRequest(methods.agent.session.new, ({ params }) => {
      const id = `s${self.sessions.length + 1}`;
      self.sessions.push({ id, cwd: params.cwd, meta: params._meta });
      cwdOf.set(id, params.cwd);
      return { sessionId: id };
    })
    .onRequest(methods.agent.session.resume, ({ params }) => {
      self.resumed.push(params.sessionId);
      cwdOf.set(params.sessionId, params.cwd);
      return {};
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      let stop: 'end_turn' | 'refusal' = 'end_turn';
      const text = (params.prompt as ContentBlock[]).map((b) => (b.type === 'text' ? b.text : '')).join('');
      self.prompts.push({ session: params.sessionId, text });
      const sessionId = params.sessionId;
      const t: Turn = {
        session: sessionId,
        text,
        say: (s) => client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: s } } }),
        update: (u) => client.notify(methods.client.session.update, { sessionId, update: u as never }),
        write: (path, body) => {
          // as an agent reads its brief: a run file is where the brief names it (absolute)
          const runDir = runDirOf(self.prompts.find((p) => p.session === sessionId)!.text);
          const m = path.match(/^\.work\/runs\/[^/]+\/(.+)$/);
          const f = runDir && m ? join(runDir, m[1]!) : join(cwdOf.get(sessionId)!, path);
          mkdirSync(join(f, '..'), { recursive: true });
          writeFileSync(f, body);
        },
      };
      running++;
      try {
        const b = self.turns.shift();
        if (b) stop = (await b(t)) ?? 'end_turn';
        else {
          // does its job: writes every file its brief says it writes
          const first = self.prompts.find((p) => p.session === sessionId)!.text;
          for (const f of writesOf(first)) {
            mkdirSync(join(f, '..'), { recursive: true });
            writeFileSync(f, 'Done.\n');
          }
          await t.say('Done.');
        }
      } finally {
        running--;
      }
      return { stopReason: stop };
    });
  self.connect = ((cApp: ClientApp) => {
    const c = cApp.connect(app);
    return { agent: c.agent, close: () => c.close() };
  }) as never;
  return self;
}

/** The run folder a brief names (absolute), and its run id. */
const runDirOf = (prompt: string) => prompt.match(/`([^`\n]*[\\/]\.work[\\/]runs[\\/][^\\/`]+)[\\/]/)?.[1];
const runIdOf = (prompt: string) => runDirOf(prompt)!.split(/[\\/]/).pop()!;
/** The files a brief says the step writes. */
const writesOf = (prompt: string) => (prompt.split('Writes:\n')[1] ?? '').split('\n\n')[0]!.split('\n').map((l) => l.match(/`([^`]+)`/)?.[1]).filter((x): x is string => !!x);
/** Polls until f holds. fb.sh is slow on Windows CI (a bash start per call), so the budget is wide
 *  and polls (and the run's own refresh) are sparse; on a miss it says what the run shows. */
let shown: () => Promise<unknown> = async () => undefined;
const until = async (f: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out; the run shows ${JSON.stringify(await shown().catch((e) => String(e)), null, 1).slice(0, 6000)}`);
};

async function launch(ag: ReturnType<typeof fakeAgent>) {
  const d = repo();
  const root = join(TMP, `root${++n}`);
  const events: RunEvent[] = [];
  const runs = createRunManager({ root, readDirs: [d], agent: () => ({ agent: agentOf('claude')! }), connect: ag.connect, refreshMs: 1000, streams: new Set([(e: RunEvent) => events.push(e)]), recents: configStore(root) });
  const launcher = createLauncher(runs);
  const p = launcher.plan({ project: 'p1', workflow: 'main', version: 1, doc: MINI, folder: d });
  expect(p.ok).toBe(true);
  const r = await launcher.launch({ token: p.token, inputs: { request: 'A note about tea.' } });
  expect(r).toMatchObject({ ok: true });
  const rid = (r as { rid: string }).rid;
  shown = async () => {
    const v = await runs.view(rid);
    return { state: v.run.state, note: v.run.note, items: v.run.items.map((i) => [i.kind, i.key ?? i.question, !!i.answered]), prompts: ag.prompts, lines: v.lines.slice(-12).map((l) => `${l.kind}: ${l.text}`) };
  };
  return { runs, rid, folder: d, events };
}

describe('the platform walks the run', { timeout: 300_000 }, () => {
  it('an agent asks: its own card, the answer goes word for word into its session; the gate is the person\'s; reject loops back', async () => {
    const ag = fakeAgent();
    const writeNote = (body: string) => async (t: Turn) => {
      t.write(`.work/runs/${runIdOf(ag.prompts.find((p) => p.session === t.session)!.text)}/note.md`, body);
      await t.say('Wrote it.');
    };
    ag.turns.push(async (t) => {
      // what its harness sends on its own: a thought and a plan, kept as they came
      await t.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The tone decides the words.' } });
      await t.update({ sessionUpdate: 'plan', entries: [{ content: 'Ask the tone', status: 'in_progress', priority: 'high' }, { content: 'Write the note', status: 'pending', priority: 'high' }] });
      await t.say('One thing first.\n\nWarm or formal?');
    }, writeNote('Tea is warm. Drink it.\n'));
    const { runs, rid, folder } = await launch(ag);

    // the writer's question is its own card, named for it, not the run's
    await until(async () => (await runs.view(rid)).run.items.some((i) => i.kind === 'question' && !i.answered));
    let v = await runs.view(rid);
    const q = v.run.items.find((i) => i.kind === 'question')!;
    expect(q).toMatchObject({ asks: 'writer', question: 'One thing first.\n\nWarm or formal?', lane: 'e-main.write' });
    expect(v.run.driver).toBe('engine');
    expect(v.lines.find((l) => l.kind === 'thought')).toMatchObject({ text: 'The tone decides the words.', lane: 'e-main.write' });
    expect(v.run.lanes.find((l) => l.id === 'e-main.write')?.plan).toEqual([{ text: 'Ask the tone', state: 'running' }, { text: 'Write the note', state: 'pending' }]);
    // one session per agent step, started as that agent (its own role, tools and model)
    expect(ag.sessions).toHaveLength(1);
    expect(ag.sessions[0]!.meta).toMatchObject({ claudeCode: { options: { agent: expect.stringContaining('writer') } } });
    // its first message is the workflow's words only: the task, the files, nothing about how it runs
    expect(ag.prompts[0]!.text).toMatch(/^Write a two-sentence note about the request\./);
    expect(ag.prompts[0]!.text).not.toMatch(/REPORT|fb\.sh|FlowBench|Job:/);
    // it works in the run's worktree; its run files are in the main checkout, named where they are
    expect(ag.sessions[0]!.cwd).toContain(join('.work', 'run-wt'));
    expect(ag.prompts[0]!.text).toContain(`${join(folder, '.work', 'runs', runIdOf(ag.prompts[0]!.text))}/note.md`);

    await runs.answer(rid, q.id, 'reply', 'Warm');
    await until(async () => (await runs.view(rid)).run.items.some((i) => i.kind === 'gate' && !i.answered));
    // the answer went into the same session, word for word
    expect(ag.prompts[1]).toEqual({ session: 's1', text: 'Warm' });
    expect(ag.sessions).toHaveLength(1);
    // your answer shows once in the conversation
    expect((await runs.view(rid)).lines.filter((l) => l.kind === 'you' && l.text === 'Warm')).toHaveLength(1);

    // reject: the gate sends the note back; the writer starts over in a new session
    ag.turns.push(writeNote('Tea is good. Have some.\n'));
    v = await runs.view(rid);
    const g = v.run.items.find((i) => i.kind === 'gate' && !i.answered)!;
    await runs.answer(rid, g.id, 'reject', 'Shorter, please');
    await until(async () => (await runs.view(rid)).run.items.filter((i) => i.kind === 'gate' && !i.answered).length === 1 && ag.prompts.length === 3);
    // (a gate asked again within the same second is a new card, not the answered one)
    expect(ag.sessions).toHaveLength(2);
    // the new try gets its brief and the reviewer's words as written, nothing about loops or tries
    expect(ag.prompts[2]!.text).toMatch(/\n\nShorter, please$/);
    expect(ag.prompts[2]!.text).not.toMatch(/Retry|loop/);
    const runId = runIdOf(ag.prompts[2]!.text);
    expect(readFileSync(join(folder, '.work', 'runs', runId, 'loops', 'main.c4.feedback'), 'utf8')).toContain('Shorter, please');

    const g2 = (await runs.view(rid)).run.items.find((i) => i.kind === 'gate' && !i.answered)!;
    await runs.answer(rid, g2.id, 'approve');
    await until(async () => (await runs.view(rid)).run.state === 'done');
    expect(readFileSync(join(folder, '.work', 'runs', runId, 'note.md'), 'utf8')).toBe('Tea is good. Have some.\n');
    v = await runs.view(rid);
    // the run speaks for itself: no orchestrator turn ran, every prompt went to the writer
    expect(ag.prompts.every((p) => !/orchestrat/i.test(p.text))).toBe(true);
    // its moves are milestone lines, never shell commands it did not run
    expect(v.lines.some((l) => l.kind === 'milestone' && l.verb === 'gate' && l.key === 'main.ok' && l.fields?.[0] === 'approve')).toBe(true);
    expect(v.lines.some((l) => /fb\.sh/.test(l.text))).toBe(false);
    await runs.idle();
  });

  it('a run started without the app\'s dialog (MCP, POST /runs) is walked by the app from the workflow dressed into the repo', async () => {
    const ag = fakeAgent();
    const writeNote = async (t: Turn) => {
      t.write(`.work/runs/${runIdOf(ag.prompts.find((p) => p.session === t.session)!.text)}/note.md`, 'Tea.\n');
      await t.say('Wrote it.');
    };
    ag.turns.push(writeNote, writeNote);
    const { runs, rid, folder } = await launch(ag);
    await until(async () => (await runs.view(rid)).run.items.some((i) => i.kind === 'gate' && !i.answered));
    const g = (await runs.view(rid)).run.items.find((i) => i.kind === 'gate' && !i.answered)!;
    await runs.answer(rid, g.id, 'approve');
    await until(async () => (await runs.view(rid)).run.state === 'done');
    // the dress put the workflow in the repo
    expect(JSON.parse(readFileSync(join(folder, '.flowbench', 'workflow.json'), 'utf8'))).toMatchObject({ format: 'flowbench.workflow/v1', root: 'main' });

    // what POST /runs does: a folder, a command and inputs, no definition
    const rid2 = await runs.start(folder, 'mini', { request: 'Another note.' });
    const v = await runs.view(rid2);
    expect(v.run.driver).toBe('engine');
    await until(async () => (await runs.view(rid2)).run.items.some((i) => i.kind === 'gate' && !i.answered));
    expect(ag.prompts.every((p) => !/orchestrat/i.test(p.text))).toBe(true);
    await runs.idle();
  });

  it('a message to a working agent reaches it mid-turn; to an idle one it is answered in its own session', async () => {
    const ag = fakeAgent();
    let release!: () => void;
    ag.turns.push(async (t) => {
      await new Promise<void>((r) => (release = r));
      t.write(`.work/runs/${runIdOf(t.text)}/note.md`, 'Tea.\n');
      await t.say('Wrote it.');
    });
    const { runs, rid } = await launch(ag);
    await until(async () => (await runs.view(rid)).run.answersNow === true);
    // to the run: the one agent that works takes it, at once, while it works
    expect(await runs.message(rid, 'why tea?')).toBe('delivered');
    // the person's words as typed, nothing around them
    expect(ag.steered).toEqual(['why tea?']);
    let v = await runs.view(rid);
    expect(v.lines.find((l) => l.kind === 'you' && l.text === 'why tea?')).toMatchObject({ lane: 'e-main.write' });
    release();
    await until(async () => (await runs.view(rid)).run.items.some((i) => i.kind === 'gate' && !i.answered));
    expect(ag.prompts).toHaveLength(1); // no extra turn: it was delivered in the one that ran

    // the writer is idle now (the run waits on the gate): a message to it is a turn on its own session
    ag.turns.push(async (t) => t.say('Because you asked for tea.'));
    expect(await runs.message(rid, 'and why two sentences?', false, 'e-main.write')).toBe('sent');
    await until(() => ag.prompts.length === 2);
    await runs.idle();
    expect(ag.prompts[1]!.session).toBe('s1');
    expect(ag.prompts[1]!.text).toContain('and why two sentences?');
    v = await runs.view(rid);
    // the gate still waits: talking to an agent does not answer it
    expect(v.run.items.some((i) => i.kind === 'gate' && !i.answered)).toBe(true);
    expect(v.run.state).toBe('needs-you');
  });

  it('an agent that declines halts the run on its step; Retry with a note sends the note as typed into its session', async () => {
    const ag = fakeAgent();
    ag.turns.push(async (t) => {
      await t.say('The request is empty.');
      return 'refusal';
    });
    const { runs, rid } = await launch(ag);
    await until(async () => (await runs.view(rid)).run.items.some((i) => i.kind === 'halt' && !i.answered));
    const h = (await runs.view(rid)).run.items.find((i) => i.kind === 'halt')!;
    expect(h.key).toBe('main.write');
    expect((await runs.view(rid)).run.note).toContain('writer declined to go on');
    ag.turns.push(async (t) => {
      t.write(`.work/runs/${runIdOf(ag.prompts[0]!.text)}/note.md`, 'Tea.\n');
      await t.say('Wrote it.');
    });
    await runs.answer(rid, h.id, 'retry', 'It is about tea');
    await until(async () => (await runs.view(rid)).run.items.some((i) => i.kind === 'gate' && !i.answered));
    expect(ag.prompts[1]).toEqual({ session: 's1', text: 'It is about tea' });
    await runs.idle();
  });
});

describe('a run started in a terminal (flowbench run)', { timeout: 300_000 }, () => {
  it('is walked by the same engine: the agent hears only its brief, the terminal asks what a card would ask', async () => {
    // a dressed, committed repo: the app's launch dresses it; that first run is abandoned
    const first = fakeAgent();
    const { runs, rid, folder } = await launch(first);
    await until(async () => (await runs.view(rid)).run.items.some((i) => i.kind === 'gate' && !i.answered));
    await runs.abandon(rid, 'done with it');
    await runs.idle();

    const { runInTerminal } = await import('../src/runs/terminal.js');
    const ag = fakeAgent();
    const out: string[] = [];
    const asked: string[] = [];
    const replies = ['1'];
    const code = await runInTerminal({
      root: join(TMP, `root${++n}`),
      repo: folder,
      command: 'mini',
      inputs: {},
      words: 'A note about coffee.',
      io: { out: (l) => out.push(l), ask: async (p) => (asked.push(p), replies.shift()) },
      connect: ag.connect,
      pollMs: 250,
    });
    expect(code).toBe(0);
    // the gate, as the app's card would ask it
    expect(out).toContain('Keep this note?');
    expect(out.some((l) => /^ {2}1\. Approve/.test(l))).toBe(true);
    expect(asked).toEqual(['Pick 1-2: ']);
    expect(out.at(-1)).toMatch(/^Done/);
    // one session, its brief: the workflow's words and the request, none of the platform's
    expect(ag.prompts).toHaveLength(1);
    expect(readFileSync(join(runDirOf(ag.prompts[0]!.text)!, 'request.md'), 'utf8')).toContain('A note about coffee.');
    expect(ag.prompts[0]!.text).not.toMatch(/REPORT|fb\.sh|FlowBench/);
  });

  it('an answer given in the app while the terminal waits is said at once; the terminal asks no more', async () => {
    const first = fakeAgent();
    const { runs, rid, folder } = await launch(first);
    await until(async () => (await runs.view(rid)).run.items.some((i) => i.kind === 'gate' && !i.answered));
    await runs.abandon(rid, 'done with it');
    await runs.idle();

    const { runInTerminal } = await import('../src/runs/terminal.js');
    const root = join(TMP, `root${++n}`);
    // the app: another process over the same records
    const app = createRunManager({ root, readDirs: [folder], agent: () => ({ agent: agentOf('claude')! }), streams: new Set() });
    app.init();
    const ag = fakeAgent();
    const out: string[] = [];
    const asked: string[] = [];
    const ask = async (p: string, signal?: AbortSignal): Promise<string | undefined> => {
      asked.push(p);
      const run = (await app.list()).find((r) => r.state === 'needs-you');
      const v = run ? await app.refresh(run.rid) : undefined;
      const gate = v?.items.find((i) => i.kind === 'gate' && !i.answered);
      if (run && gate) await app.answer(run.rid, gate.id, 'approve');
      // the person never types: only the answer elsewhere ends this question
      return new Promise((done) => signal?.addEventListener('abort', () => done(undefined)));
    };
    const code = await runInTerminal({ root, repo: folder, command: 'mini', inputs: {}, words: 'A note about tea.', io: { out: (l) => out.push(l), ask }, connect: ag.connect, pollMs: 250 });
    expect(code).toBe(0);
    expect(asked).toEqual(['Pick 1-2: ']);
    expect(out).toContain('· Answered in the app: Approve; the run goes on.');
    expect(out.at(-1)).toMatch(/^Done/);
  });
});
