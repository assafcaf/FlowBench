/** The run talk's tools (ADR-0060): read the pace, set and undo a control, every refusal an answer. */
import { fail, ok, type Control, type EngineEvent, type Result } from '@flowbench/contracts';
import type { Run } from '@flowbench/engine';
import { ContractError } from '@flowbench/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { OUTSIDE, TOOLS, runTool, type Runs } from '../src/index.js';
import { agent, errors, heldRun, planOf } from './support.js';

afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

/** The port over a real engine run, as the Gateway would carry it: a refusal keeps its code and words. */
function over(run: Run, o: { readFails?: boolean } = {}): Runs & { sent: Array<{ body: unknown; key: string }> } {
  const sent: Array<{ body: unknown; key: string }> = [];
  return {
    sent,
    events: (): Promise<Result<EngineEvent[]>> => Promise.resolve(o.readFails === true ? fail('unavailable', 'The Gateway does not answer.') : ok([...run.events])),
    control: async (body: Omit<Control, 'key' | 'via'>, key: string): Promise<Result<{ seq: number }>> => {
      sent.push({ body, key });
      try {
        await run.control({ ...body, by: 'assaf', via: 'orchestrator' });
        return ok({ seq: run.events.at(-1)?.seq ?? 0 });
      } catch (e) {
        return e instanceof ContractError ? fail(e.code, e.message) : fail('unavailable', String(e));
      }
    },
  };
}

const items = planOf([agent('a', { name: 'Slices', items: { list: 'l.md', max: 5, first: false } })], [['a']]);

describe('the run talk\'s tools', () => {
  it('offer the pace, a control and its undo; the pace reads only', () => {
    expect(TOOLS.map((t) => [t.name, t.readOnly])).toEqual([['run_pace', true], ['set_run_control', false], ['undo_run_control', false]]);
    expect(TOOLS.find((t) => t.name === 'set_run_control')?.description).toContain(OUTSIDE);
  });

  it('set a cap at once and say what stands; undo it; a value the run cannot take comes back with its reason and the way that exists', async () => {
    const { run, release } = await heldRun(items, ['- a', '- b', '- c']);
    const runs = over(run);
    let n = 0;
    const o = { runs, newKey: () => `k${String((n += 1))}` };
    expect(await runTool(o, 'run_pace', {})).toMatchObject({ ok: true, fanOuts: [{ step: 'main.a', max: 5 }] });
    const set = await runTool(o, 'set_run_control', { change: { what: 'cap', at: 2 } });
    expect(set).toMatchObject({ ok: true, set: 'at most 2 at once', inForce: [{ text: 'at most 2 at once', by: 'assaf', via: 'orchestrator' }] });
    expect(runs.sent).toEqual([{ body: { change: { what: 'cap', at: 2 } }, key: 'k1' }]);
    expect(await runTool(o, 'set_run_control', { change: { what: 'cap', at: 9 } })).toMatchObject({ ok: false, code: 'invalid', refused: expect.stringMatching(/at most 5 at once.*new version.*Continue/) as unknown });
    expect(await runTool(o, 'undo_run_control', { seq: set['seq'] })).toMatchObject({ ok: true, set: 'Undone: no cap of its own now', inForce: [] });
    release();
    await run.settled();
  });

  it('refuse what is not a control, naming what a talk can set, and say so when the run cannot be read', async () => {
    const { run, release } = await heldRun(items, ['- a']);
    const o = { runs: over(run) };
    expect(await runTool(o, 'set_run_control', { change: { what: 'skip', step: 'main.a' } })).toMatchObject({ ok: false, refused: expect.stringContaining(OUTSIDE) as unknown });
    expect(await runTool(o, 'set_run_control', {})).toMatchObject({ ok: false });
    expect(await runTool(o, 'undo_run_control', { seq: 'x' })).toMatchObject({ ok: false, refused: expect.stringContaining('by its seq') as unknown });
    expect(await runTool(o, 'stop_run', {})).toMatchObject({ ok: false, validNames: ['run_pace', 'set_run_control', 'undo_run_control'] });
    // a Gateway whose log shows no control after it took one: said plainly, with the pace
    const quiet: Runs = { events: () => Promise.resolve(ok([...run.events].filter((e) => e.type !== 'RunControlled'))), control: () => Promise.resolve(ok({ seq: 1 })) };
    expect(await runTool({ runs: quiet }, 'set_run_control', { change: { what: 'pause', paused: true } })).toMatchObject({ ok: true, set: 'The control was recorded.' });
    const blind = { runs: over(run, { readFails: true }) };
    expect(await runTool(blind, 'run_pace', {})).toEqual({ ok: false, refused: 'The Gateway does not answer.', code: 'unavailable' });
    expect(await runTool(blind, 'set_run_control', { change: { what: 'pause', paused: true } })).toMatchObject({ ok: true, set: expect.stringContaining('could not be read back') as unknown });
    release();
    await run.settled();
  });
});
