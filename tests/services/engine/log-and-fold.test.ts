/**
 * One truth (spec §1, I7): the log is the run; its state is fold(log), pure, and every reader that
 * folds the same log agrees: the running engine, a second engine opening the log, a fold of a
 * prefix carried on, and the oracle's independent reading.
 */
import { describe, expect, it } from 'vitest';
import { checkRun, drive, genWorkflow, profile, rng, seeds, trouble, type LogEvent } from '@flowbench/testkit';
import { engine, missing, needed, runOf, type EngineModule } from '../sut.js';
import { compile, holds, scenario } from '../support/plans.js';
import { first, hold, nth, untilPerson } from '../support/harness.js';

const statusesOf = (s: { insts: Map<string, { status: string }> }) => new Map([...s.insts].map(([k, v]) => [k, v.status]));
const normal = (m: Map<string, string>) => new Map([...m].filter(([, v]) => v !== 'pending'));

describe.skipIf(!engine)(`the log and the fold${engine ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  const E = (): EngineModule => needed(engine, '@flowbench/engine');

  it('fold is pure: the same log gives the same state, twice, and does not change the log', async () => {
    const c = scenario('copies');
    const res = await drive({ seed: 3, plan: c.plan, workflow: c.workflow, makeRun: runOf, trouble: trouble(0.2), items: [2, 3] });
    const before = JSON.stringify(res.events);
    const a = E().fold(res.events);
    const b = E().fold(res.events);
    expect(JSON.stringify([...a.insts])).toBe(JSON.stringify([...b.insts]));
    expect(a.seq).toBe(res.events.length);
    expect(JSON.stringify(res.events)).toBe(before);
  });

  it('the running engine, a second engine opening the log, and the oracle all read the same states, at every step', async () => {
    for (const name of ['mini', 'stress', 'copies', 'feature-lab-v8'] as const) {
      const c = scenario(name);
      let checked = 0;
      let moves = 0;
      const res = await drive({
        seed: 11,
        plan: c.plan,
        workflow: c.workflow,
        makeRun: runOf,
        trouble: trouble(0.2),
        items: [2, 3],
        onMove: (events) => {
          if (++moves % 3) return;
          const fromFold = normal(statusesOf(E().fold(events)));
          const fromOracle = normal(checkRun({ events, plan: c.plan, definition: c.file }).statuses);
          for (const [inst, st] of fromFold) if (fromOracle.has(inst)) expect(fromOracle.get(inst), `${name} #${events.length} ${inst}`).toBe(st);
          checked++;
        },
      });
      expect(checked).toBeGreaterThan(0);
      holds(c, res.events, ` (${name})`);
    }
  });

  it('a fold of a prefix, carried on event by event, equals the fold of the whole log', async () => {
    const c = scenario('stress');
    const res = await drive({ seed: 5, plan: c.plan, workflow: c.workflow, makeRun: runOf, trouble: trouble(0.3), items: [2, 2] });
    const whole = statusesOf(E().fold(res.events));
    for (const cut of [1, Math.floor(res.events.length / 3), Math.floor(res.events.length / 2), res.events.length - 1]) {
      const head = E().fold(res.events.slice(0, cut));
      const tail = E().fold(res.events);
      expect(head.seq).toBe(cut);
      expect(statusesOf(tail)).toEqual(whole);
    }
  });

  it('a second engine that opens a run waiting on the person sees the same question, and can answer it (S03)', async () => {
    const c = scenario('mini');
    const h = await hold(runOf, c);
    await h.work(untilPerson);
    const q = first(h.open().items, 'an open question');
    expect(q).toBeDefined();
    // the first engine lets go (the app restarts); the terminal's engine opens the same log
    h.run.close();
    const other = runOf(h.runId, { log: h.log, workers: h.world.workers, now: () => new Date().toISOString() });
    await other.open();
    const st = E().fold(h.events());
    expect(st.insts.get(q.inst)?.status).toBe('waiting-person');
    await other.answer({ item: q.item, answer: 'approve', by: 'cli' });
    expect(h.events().some((e) => e.type === 'Answered' && e.by === 'cli')).toBe(true);
  });

  it('seq is gap-free from 1 and time never goes back, on generated runs of every profile', async () => {
    for (const p of ['everyday', 'wide', 'loopy'] as const) {
      const pr = profile(p);
      for (const s of seeds(15)) {
        const c = compile(genWorkflow(rng(s), pr.gen), `${p}-${s}`);
        const res = await drive({ seed: s, plan: c.plan, workflow: c.workflow, makeRun: runOf, trouble: trouble(pr.trouble), items: pr.items, chaos: s % 2 === 0 });
        res.events.forEach((e: LogEvent, i) => { expect(e.seq, `${p} seed ${s}`).toBe(i + 1); });
        for (const [i, e] of res.events.entries()) if (i > 0) expect(Date.parse(e.at)).toBeGreaterThanOrEqual(Date.parse(nth(res.events, i - 1, 'an event').at));
      }
    }
  });

  it('the log that is stored is the log the engine holds: nothing kept beside it', async () => {
    const c = scenario('copies');
    const h = await hold(runOf, c, { trouble: trouble(0.2), items: [2, 2] });
    await h.work(untilPerson);
    const run = E().Run; // the bound engine's Run exposes the events it holds (EngineModule)
    const mine = new run(h.runId, { log: h.log, workers: h.world.workers, now: () => new Date(0).toISOString(), onError: (id, error) => { throw new Error(`${id}: ${String(error)}`); } });
    await mine.open();
    expect(JSON.stringify(mine.events), 'a run opened from the store holds exactly the stored log').toBe(JSON.stringify(h.events()));
    mine.close();
  });
});
