/** Connection rules: C2, C1, F7, F8, C22, F21, C21, F9, F18, F10, C18, C19, F17, F35, F36. */
import type { Connection, Step, Workflow } from '@flowbench/schema';
import { CHECK_FAIL, CHECK_PASS, STARTING_KINDS, decisionsOf, reachable, reaching, stagesOf } from '../graph/index.js';
import { connAt, q, stepAt, type Ctx } from './context.js';
import type { WorkflowGraph } from '../graph/index.js';
import { must } from '../fault.js';

export const MAX_ATTEMPTS = 20;
/** ADR-0069: a loop with a token budget may allow this many tries (the engine's own bound). */
export const MAX_ATTEMPTS_BUDGET = 100;
export const MAX_FANOUT = 16;
export const MAX_DEPTH = 3;

export function checkConnections(ctx: Ctx): void {
  for (const { wf, wi, g } of ctx.workflows()) {
    const st = stagesOf(g);
    const outgoing = (step: string, port: string) => wf.connections.filter((c) => c.from.step === step && c.from.port === port);

    wf.connections.forEach((c, ci) => {
      const at = connAt(wf, wi, ci);
      // C21: kind-specific fields.
      if (c.kind !== 'dispatch') {
        const f = (['forEach', 'fanOut', 'join'] as const).find((k) => c[k] !== undefined);
        if (f) ctx.report('C21', at, `Connection ${c.id} is ${c.kind === 'after' ? 'an' : 'a'} ${c.kind} but sets ${f}. Only dispatch connections fan out.`, { action: 'remove' });
      }
      if (c.kind !== 'loop') {
        const f = (['maxAttempts', 'maxTokens', 'onExhausted'] as const).find((k) => c[k] !== undefined);
        if (f) ctx.report('C21', at, `Connection ${c.id} is ${c.kind === 'after' ? 'an' : 'a'} ${c.kind} but sets ${f}. Only loop connections count tries.`, { action: 'remove' });
      }

      const from = g.byId.get(c.from.step);
      const to = g.byId.get(c.to.step);
      if (c.kind === 'loop') {
        const desc = `The loop from ${q(g, c.from.step)} back to ${q(g, c.to.step)}`;
        // C2
        if (c.maxAttempts === undefined) {
          ctx.report('C2', at, `${desc} has no limit on tries. Set how many tries are allowed.`, { action: 'set-max-attempts' });
        } else if (!Number.isInteger(c.maxAttempts) || c.maxAttempts < 1 || c.maxAttempts > (c.maxTokens !== undefined ? MAX_ATTEMPTS_BUDGET : MAX_ATTEMPTS)) {
          const most = c.maxTokens !== undefined ? `${MAX_ATTEMPTS_BUDGET} (it has a token budget)` : `${MAX_ATTEMPTS}, or up to ${MAX_ATTEMPTS_BUDGET} with a token budget`;
          ctx.report('C2', { ...at, pointer: `${at.pointer}/maxAttempts` }, `${desc} allows ${c.maxAttempts} tries. Set a whole number from 1 to ${most}.`, { action: 'set-max-attempts' });
        }
        // C1 / F7
        if (from && from.kind !== 'check' && from.kind !== 'gate') {
          ctx.report('C1', at, `The loop from "${from.name}" starts at a step that cannot decide pass or fail. Start it at a Script · pass/fail "fail" or a Gate decision.`);
        } else if (from?.kind === 'check' && c.from.port !== undefined && c.from.port !== CHECK_FAIL) {
          ctx.report('F7', at, `The loop from "${from.name}" starts at its "${c.from.port}" port. A loop goes back on failure: start it at "fail".`);
        }
      }

      if (c.kind === 'dispatch' && from && to) {
        // F9
        if (c.forEach !== undefined && !(ctx.portsOf(wf, from.id)?.outputs ?? []).some((p) => p.name === c.forEach)) {
          ctx.report('F9', { ...at, pointer: `${at.pointer}/forEach` }, `Dispatch to "${to.name}" loops over "${c.forEach}", which "${from.name}" does not output.`);
        }
        if (c.fanOut !== undefined && (!Number.isInteger(c.fanOut) || c.fanOut < 1 || c.fanOut > MAX_FANOUT)) {
          ctx.report('F9', { ...at, pointer: `${at.pointer}/fanOut` }, `Dispatch to "${to.name}" runs ${c.fanOut} at once. Set fanOut to a whole number from 1 to ${MAX_FANOUT}.`);
        }
      }
    });

    checkKeptSessions(ctx, wf, wi, g);

    for (const s of g.steps) {
      // F8
      if (s.kind === 'check') {
        for (const port of [CHECK_PASS, CHECK_FAIL]) {
          if (!outgoing(s.id, port).length) {
            const where = port === CHECK_FAIL ? 'a retry loop, a Gate or an End' : 'the next step';
            ctx.report('F8', { ...stepAt(wf, wi, s), port }, `"${s.name}" has no connection on "${port}". Connect it to ${where}.`, { action: 'connect-port' });
          }
        }
      }
      // C22
      if (s.kind === 'gate') {
        const ds = decisionsOf(s);
        ds.forEach((d, di) => {
          const n = outgoing(s.id, d).length;
          // A yes/no gate: the first decision goes on, the second usually sends the work back.
          // With more decisions nothing says which goes where, so no guess is offered.
          const how = ds.length !== 2 ? 'Connect it to the step it leads to, or an End.' : `Connect it (${di === 0 ? 'usually a handoff to the next step or an End' : 'usually a loop back'}).`;
          if (n === 0) ctx.report('C22', { ...stepAt(wf, wi, s), port: d }, `Decision "${d}" of "${s.name}" is not connected. ${how}`, { action: 'connect-port' });
          else if (n > 1) ctx.report('C22', { ...stepAt(wf, wi, s), port: d }, `Decision "${d}" of "${s.name}" has ${n} connections. Keep one.`, { action: 'remove' });
        });
      }
    }

    // F21: a gate or check guards the work after it; nothing before it may go around it. Over
    // starting connections only, so a loop back is no way around. An End is no work: it
    // finishes once every input is in, the decision's too, so other outputs may go there.
    for (const guard of g.steps) {
      if (guard.kind !== 'gate' && guard.kind !== 'check') continue;
      const goOn = guard.kind === 'check' ? CHECK_PASS : decisionsOf(guard)[0];
      const guarded = new Set(
        must(g.succ.get(guard.id), 'g.succ.get(guard.id)').filter((c) => c.from.port === goOn && must(g.byId.get(c.to.step), 'g.byId.get(c.to.step)').kind !== 'end').map((c) => c.to.step),
      );
      guarded.delete(guard.id);
      if (!guarded.size) continue;
      const preds = [...new Set(must(g.pred.get(guard.id), 'g.pred.get(guard.id)').map((c) => c.from.step))].filter((p) => p !== guard.id);
      for (const p of preds) {
        for (const first of must(g.succ.get(p), 'g.succ.get(p)')) {
          if (first.to.step === guard.id) continue;
          const hit = bypass(g.succ, first, guard.id, guarded);
          if (!hit) continue;
          const ci = wf.connections.indexOf(first);
          const via = hit.via.length ? ` through ${hit.via.map((id) => q(g, id)).join(', ')}` : '';
          ctx.report(
            'F21',
            connAt(wf, wi, ci),
            `${q(g, p)} reaches ${q(g, hit.to)}${via} without going through ${guardWord(guard)}. Route it through the ${guard.kind === 'gate' ? 'gate' : 'pass/fail script'}, or remove the connection.`,
            { action: 'remove' },
          );
        }
      }
    }

    // F18 (warning): a step run once per item writes every output to one path unless it has {item}.
    for (const s of g.steps) {
      if (s.kind !== 'agent' && s.kind !== 'script') continue;
      const each = must(g.pred.get(s.id), 'g.pred.get(s.id)').find((c) => c.kind === 'dispatch' && c.forEach !== undefined);
      if (!each || !(ctx.portsOf(wf, each.from.step)?.outputs ?? []).some((p) => p.name === each.forEach)) continue; // F9
      for (const p of must(ctx.portsOf(wf, s.id), 'ctx.portsOf(wf, s.id)').outputs) {
        const def = p.artifact !== undefined ? ctx.artifacts.get(p.artifact) : undefined;
        if (!def) continue; // F1
        const ext = def.format === 'json' ? 'json' : 'md';
        const path = def.path ?? `.work/runs/{run}/${def.name}.${ext}`;
        if (path.includes('{item}')) continue;
        const fix = def.path ? path.replace(/(\.[a-z0-9]+)?$/i, (x) => `-{item}${x}`) : `.work/runs/{run}/${def.name}-{item}.${ext}`;
        ctx.report(
          'F18',
          { ...stepAt(wf, wi, s), port: p.name },
          `"${s.name}" runs once per item of "${each.forEach}" (dispatch ${each.id}), but every instance writes its output "${p.name}" to ${path}, so they overwrite each other. Give artifact "${def.name}" a path with {item}, such as ${fix}.`,
        );
      }
    }

    // F10: dispatch depth, and dispatching agents keep the Agent tool.
    const depth = must(ctx.fg.depth.get(wf.id), 'ctx.fg.depth.get(wf.id)');
    for (const s of g.steps) {
      const d = depth.get(s.id) ?? 0;
      if (d > MAX_DEPTH) {
        ctx.report('F10', stepAt(wf, wi, s), `"${s.name}" would run ${d} levels below the main session; Claude Code allows ${MAX_DEPTH}. Dispatch it from a higher step.`);
      }
      if (s.kind === 'agent' && d >= 1) {
        const agent = ctx.agents.get(s.agent);
        const dispatches = must(g.succ.get(s.id), 'g.succ.get(s.id)').filter((c) => c.kind === 'dispatch');
        if (agent && dispatches.length && (agent.disallowedTools ?? []).some((t) => t === 'Agent' || t === 'Task')) {
          ctx.report('F10', stepAt(wf, wi, s), `"${s.name}" dispatches ${q(g, must(dispatches[0], 'dispatches[0]').to.step)}, but agent "${agent.name}" disallows the Agent tool. Remove Agent from its disallowed tools.`);
        }
      }
    }

    // C18 / C19: peers.
    const pairs = new Set<string>();
    for (const s of g.steps) {
      if (s.kind !== 'agent') continue;
      (s.peers ?? []).forEach((p, j) => {
        const peer = g.byId.get(p);
        if (!peer) return; // F1
        const at = stepAt(wf, wi, s, `/peers/${j}`);
        if (peer.id === s.id || peer.kind !== 'agent') {
          ctx.report('C18', at, `"${s.name}" lists "${peer.name}" as a peer, but only other Agent steps of the same workflow can be peers.`, { action: 'remove' });
          return;
        }
        const key = [s.id, p].sort().join('\u0000');
        if (pairs.has(key)) return;
        pairs.add(key);
        const linked = wf.connections.some((c) => (c.from.step === s.id && c.to.step === p) || (c.from.step === p && c.to.step === s.id));
        if (linked) ctx.report('C19', at, `"${s.name}" and "${peer.name}" are peers and also connected. Keep one.`, { action: 'remove' });
      });
    }

    // F17 (warning): a message to a step that may have finished.
    const peersOf = (id: string) => {
      const s = g.byId.get(id);
      return s?.kind === 'agent' ? (s.peers ?? []) : [];
    };
    wf.connections.forEach((c, ci) => {
      if (c.kind !== 'message') return;
      const from = g.byId.get(c.from.step);
      const to = g.byId.get(c.to.step);
      if (!from || !to) return;
      if (peersOf(from.id).includes(to.id) || peersOf(to.id).includes(from.id)) return;
      const sf = st.stageOf.get(from.id);
      const stt = st.stageOf.get(to.id);
      if (sf === undefined || stt === undefined || stt >= sf) return;
      ctx.report('F17', connAt(wf, wi, ci), `"${to.name}" may not be running when "${from.name}" messages it; the note waits in the channel.`);
    });
  }
}

const guardWord = (s: Step): string => (s.kind === 'gate' ? `Gate "${s.name}"` : `Script · pass/fail "${s.name}"`);

/** F21: the first guarded step reached from `first` over starting connections without passing
 *  `guard`, and the steps on the way (shortest path, breadth first). */
function bypass(succ: Map<string, Connection[]>, first: Connection, guard: string, guarded: Set<string>): { to: string; via: string[] } | undefined {
  const prev = new Map<string, string | undefined>([[first.to.step, undefined]]);
  const queue = [first.to.step];
  while (queue.length) {
    const v = must(queue.shift(), 'queue.shift()');
    if (guarded.has(v)) {
      const via: string[] = [];
      for (let u = prev.get(v); u !== undefined; u = prev.get(u)) via.unshift(u);
      return { to: v, via };
    }
    for (const c of succ.get(v) ?? []) {
      if (c.to.step === guard || prev.has(c.to.step)) continue;
      prev.set(c.to.step, v);
      queue.push(c.to.step);
    }
  }
  return undefined;
}

/** F29: the wires into an untyped input carry different artifact types, so it has none (ADR-0052:
 *  a type is derived only when the wires agree; one is never picked silently). */
export function checkPortTypes(ctx: Ctx): void {
  for (const { wf, wi, g } of ctx.workflows()) {
    for (const s of g.steps) {
      for (const p of ctx.portsOf(wf, s.id)?.inputs ?? []) {
        if (!p.conflict) continue;
        const feeds = p.conflict.map((id) => {
          const c = must(wf.connections.find((x) => x.id === id), `connection ${id}`);
          const art = ctx.portsOf(wf, c.from.step)?.outputs.find((o) => o.name === c.from.port)?.artifact;
          return `${art ?? 'nothing'} from ${q(g, c.from.step)}`;
        });
        ctx.report(
          'F29',
          { ...stepAt(wf, wi, s), port: p.name },
          `Input "${p.name}" of ${q(g, s.id)} gets ${feeds.join(' and ')}, so it has no type. Give the input a type, or make the wires carry one type.`,
          { action: 'pick-artifact' },
        );
      }
    }
  }
}

/**
 * F35, F36 (ADR-0063): a step that keeps its session between a loop's tries. Each try of a
 * worktree step has its own folder, so a session kept would work in a folder that is gone (F35).
 * A step no loop of its workflow goes back over has no second try to keep it for (F36): the steps a
 * loop runs again are the ones between where it goes back to and where it starts, as the plan's
 * `resets` names them.
 */
function checkKeptSessions(ctx: Ctx, wf: Workflow, wi: number, g: WorkflowGraph): void {
  const again = new Set<string>();
  for (const c of wf.connections) {
    if (c.kind !== 'loop') continue;
    const back = reaching(g, [c.from.step], STARTING_KINDS);
    for (const id of reachable(g, [c.to.step], STARTING_KINDS)) if (back.has(id)) again.add(id);
  }
  for (const s of g.steps) {
    if (s.kind !== 'agent' || s.session !== 'keep') continue;
    const at = stepAt(wf, wi, s, '/session');
    if (ctx.agents.get(s.agent)?.workspace === 'worktree')
      ctx.report('F35', at, `"${s.name}" keeps its session between tries, but its agent works in a worktree, and each try gets a new one. Start each try fresh, or give the agent a shared workspace.`);
    if (!again.has(s.id)) ctx.report('F36', at, `"${s.name}" keeps its session between tries, but no loop goes back to it, so it has only one try. Connect a loop back to it, or start each try fresh.`);
  }
}
