/**
 * ADR-0063: an agent step may keep its session between a loop's tries (`session: keep`). The
 * compiler writes it to the plan only when kept; it refuses it on a worktree step (F35) and on a
 * harness that cannot continue a session (T11), and warns where no loop goes back to it (F36).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { compile, runPlan, validate } from '../../src/index.js';
import { SESSION_RESUME } from '../../src/compile/targets/caps.js';
import { Ctx } from '../../src/validate/context.js';
import { checkHarnessResume } from '../../src/validate/targets.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { load, mini } from './helpers.js';
import { must } from '../../src/fault.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const json = (rel: string): unknown => JSON.parse(readFileSync(ROOT + rel, 'utf8'));

/** The minimal file (Ship → Plan → Approve plan → Done, reject loops back to Plan), Plan kept. */
function kept(): WorkflowFile {
  const f = mini();
  const plan = must(f.workflows[0]?.steps.find((s) => s.id === 'plan'), 'plan');
  if (plan.kind !== 'agent') throw new Error('plan is not an agent step');
  plan.session = 'keep';
  // the base fixture's loop has no maxAttempts (C2): give it one
  const loop = must(f.workflows[0]?.connections.find((c) => c.kind === 'loop'), 'the loop');
  loop.maxAttempts = 3;
  return f;
}

const planStep = (f: WorkflowFile) => {
  const r = runPlan(f);
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return must(r.plan.workflows[f.root]?.steps['plan'], 'plan step');
};

describe('session: keep in the plan', () => {
  it('a kept step is valid where a loop goes back over it, and its plan step says keep', () => {
    expect(validate(kept())).toEqual([]);
    expect(planStep(kept())).toMatchObject({ kind: 'agent', session: 'keep' });
  });

  it('fresh, said or not, writes nothing: the compiled output is byte-identical to a step that never said it', () => {
    const absent = kept();
    const plan = must(absent.workflows[0]?.steps.find((s) => s.id === 'plan'), 'plan');
    if (plan.kind !== 'agent') throw new Error('plan is not an agent step');
    delete plan.session;
    const fresh = structuredClone(absent);
    const p2 = must(fresh.workflows[0]?.steps.find((s) => s.id === 'plan'), 'plan');
    if (p2.kind !== 'agent') throw new Error('plan is not an agent step');
    p2.session = 'fresh';
    expect('session' in planStep(fresh)).toBe(false);
    const a = compile(absent, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION });
    const b = compile(fresh, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION });
    expect(a.ok && b.ok).toBe(true);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(runPlan(fresh))).toBe(JSON.stringify(runPlan(absent)));
  });
});

describe('F35, F36: where a kept session can live', () => {
  it('F35: a kept step whose agent works in a worktree is refused, naming what to do', () => {
    const d = validate(load('invalid/f35-kept-session-in-worktree.json'));
    expect(d.map((x) => [x.rule, x.level, x.message])).toEqual([
      ['F35', 'error', '"Plan" keeps its session between tries, but its agent works in a worktree, and each try gets a new one. Start each try fresh, or give the agent a shared workspace.'],
    ]);
    expect(d[0]?.at).toMatchObject({ workflow: 'ship', step: 'plan', pointer: '/workflows/0/steps/1/session' });
  });

  it('F36: a kept step no loop goes back over is a warning', () => {
    const d = validate(load('invalid/warnings/f36-kept-session-no-loop.json'));
    expect(d.map((x) => [x.rule, x.level, x.message])).toEqual([
      ['F36', 'warning', '"Plan" keeps its session between tries, but no loop goes back to it, so it has only one try. Connect a loop back to it, or start each try fresh.'],
    ]);
  });

  it('F36: a step between where a loop goes back to and where it starts is gone back over', () => {
    // a check between Plan and the gate whose fail goes back to Plan: Plan and the check both run again
    const f = kept();
    const w = must(f.workflows[0], 'ship');
    w.connections = w.connections.filter((c) => c.kind !== 'loop');
    w.connections.push({ id: 'c9', kind: 'loop', from: { step: 'approve', port: 'reject' }, to: { step: 'start', port: 'ticket' }, maxAttempts: 2 });
    expect(validate(f).filter((d) => d.rule === 'F36')).toEqual([]);
  });
});

describe('T11: a kept session needs a harness that can continue one', () => {
  it('every harness FlowBench runs can continue a session, as the pinned ACP agents answered initialize', () => {
    const rec = json('packages/core/test/validate/acp-initialize.json') as { harnesses: Record<string, { agentInfo: { version: string }; loadSession?: boolean; sessionCapabilities?: { resume?: object } }> };
    // the record is of the agents pinned now: a new pin records them again
    const agents = json('docker/agents/package.json') as { dependencies: Record<string, string> };
    const studio = json('packages/studio/package.json') as { dependencies: Record<string, string> };
    expect(rec.harnesses['claude']?.agentInfo.version).toBe(studio.dependencies['@agentclientprotocol/claude-agent-acp']);
    expect(rec.harnesses['codex']?.agentInfo.version).toBe(agents.dependencies['@zed-industries/codex-acp']);
    expect(rec.harnesses['pi']?.agentInfo.version).toBe(agents.dependencies['pi-acp']);
    for (const [h, can] of Object.entries(SESSION_RESUME)) {
      const r = must(rec.harnesses[h], `the record of ${h}`);
      expect(can, h).toBe(r.sessionCapabilities?.resume !== undefined || r.loadSession === true);
    }
  });

  it('accepts a kept step on each harness, and refuses it, naming the agent and harness, on one that cannot continue a session', () => {
    for (const t of ['claude', 'codex', 'pi']) expect(validate(kept(), { targets: [t] }).filter((d) => d.rule === 'T11'), t).toEqual([]);
    const ctx = new Ctx(kept(), { targets: ['pi'] });
    checkHarnessResume(ctx, { claude: true, codex: true, pi: false });
    expect(ctx.diags.map((d) => [d.rule, d.level, d.message])).toEqual([
      ['T11', 'error', '"Plan" keeps its session between tries, but its agent "planner" runs on Pi, which cannot continue a session, so every try after the first would stop. Start each try fresh, or run "planner" on a harness that can continue one.'],
    ]);
    // a step that starts each try fresh is never asked
    const fresh = new Ctx(mini(), { targets: ['pi'] });
    checkHarnessResume(fresh, { claude: false, codex: false, pi: false });
    expect(fresh.diags).toEqual([]);
  });
});
