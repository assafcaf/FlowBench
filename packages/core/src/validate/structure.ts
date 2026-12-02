/** Block-level structure: C26, C25, C12, C13, C14, C27, F5, F6. */
import { STARTING_KINDS, cyclesOf, reachable, reaching } from '../graph/index.js';
import { a, connAt, q, stepAt, type Ctx } from './context.js';
import { must } from '../fault.js';

const KIND_WORD: Record<string, string> = { handoff: 'a handoff', dispatch: 'a dispatch', message: 'a message', loop: 'a loop', after: 'an after' };

export function checkStructure(ctx: Ctx): void {
  for (const { wf, wi, g } of ctx.workflows()) {
    const triggers = g.steps.filter((s) => s.kind === 'trigger');
    const ends = g.steps.filter((s) => s.kind === 'end');
    const wfAt = { workflow: wf.id, pointer: `/workflows/${wi}` };
    const root = ctx.isRoot(wf);
    const nested = ctx.usedAsBlock(wf.id);

    // C26
    if (!triggers.length) ctx.report('C26', wfAt, `Workflow "${wf.name}" has no Trigger. Add a Trigger block and connect it.`);
    if (!ends.length) ctx.report('C26', wfAt, `Workflow "${wf.name}" has no End. Add an End block and connect it.`);
    // A workflow's Trigger says how it starts on its own: manual, schedule or event (people
    // can start it; one command each) or "called" (only as a block). Used as a block, its one
    // Trigger is where the block enters, whatever it says.
    const called = triggers.filter((t) => t.on === 'called');
    const started = triggers.length - called.length;
    if (root && !started) {
      for (const t of called) {
        ctx.report('C26', stepAt(wf, wi, t, '/on'), `Trigger "${t.name}" is "called", but "${wf.name}" is the main workflow, which people start. Make it started by people (a slash command).`);
      }
    }
    // One Trigger per workflow, root, started or block: several ways in are several workflows.
    if (triggers.length > 1) {
      ctx.report('C26', wfAt, `"${wf.name}" has ${triggers.length} Triggers; a workflow starts at one. Move each extra Trigger, with the steps only it reaches, into its own workflow.`, { action: 'split-workflow' });
    }
    if (!nested && called.length && !started && !root) {
      ctx.report('F20', wfAt, `Sub-workflow "${wf.name}" is not used by any workflow, so it never runs. Use it as a block in a workflow, or make its Trigger started by people (a slash command) so it can run on its own.`);
    }

    // C25
    for (const s of g.steps) {
      if (s.kind === 'trigger' && s.inputs?.length) {
        ctx.report('C25', stepAt(wf, wi, s, '/inputs'), `Trigger "${s.name}" has an input. Triggers only start a flow; remove the input.`, { action: 'remove' });
      }
      if (s.kind === 'end' && s.outputs?.length) {
        ctx.report('C25', stepAt(wf, wi, s, '/outputs'), `End "${s.name}" has an output. Ends only finish a flow; remove the output.`, { action: 'remove' });
      }
      if (s.kind === 'check' && (s.inputs?.length || s.outputs?.length)) {
        ctx.report('C25', stepAt(wf, wi, s), `"${s.name}" is a Script · pass/fail; its ports are fixed (in, pass, fail). Remove the ports you added.`, { action: 'remove' });
      }
      if (s.kind === 'gate' && s.outputs?.length) {
        ctx.report('C25', stepAt(wf, wi, s, '/outputs'), `Gate "${s.name}" has outputs of its own; a Gate's outputs are its decisions. Remove them and edit the decisions instead.`, { action: 'remove' });
      }
    }

    // C12: required inputs need an incoming handoff, dispatch or loop.
    for (const s of g.steps) {
      for (const p of must(ctx.portsOf(wf, s.id), 'ctx.portsOf(wf, s.id)').inputs) {
        if (!p.required || s.kind === 'trigger') continue;
        const fed = wf.connections.some((c) => c.to.step === s.id && c.to.port === p.name && (c.kind === 'handoff' || c.kind === 'dispatch' || c.kind === 'loop'));
        if (!fed) ctx.report('C12', { ...stepAt(wf, wi, s), port: p.name }, `Input "${p.name}" of "${s.name}" is not connected. Connect it, or mark it optional.`, { action: 'connect-port' });
      }
    }

    // C13: ports and artifact types at both ends.
    wf.connections.forEach((c, ci) => {
      const from = g.byId.get(c.from.step);
      const to = g.byId.get(c.to.step);
      if (!from || !to) return;
      if (c.kind === 'after') {
        if (c.from.port !== undefined || c.to.port !== undefined) {
          ctx.report('C13', connAt(wf, wi, ci), `Connection ${c.id} is "after" (order only) but names a port. Remove the ports.`);
        }
        return;
      }
      const missing = c.from.port === undefined ? from : c.to.port === undefined ? to : undefined;
      if (missing) {
        ctx.report('C13', connAt(wf, wi, ci), `Connection ${c.id} is ${KIND_WORD[c.kind]} but has no port on "${missing.name}". Name the port it connects.`, { action: 'connect-port' });
        return;
      }
      if (c.kind === 'loop') return; // a loop carries feedback back; types need not match
      const out = must(ctx.portsOf(wf, from.id), 'ctx.portsOf(wf, from.id)').outputs.find((p) => p.name === c.from.port);
      const inp = must(ctx.portsOf(wf, to.id), 'ctx.portsOf(wf, to.id)').inputs.find((p) => p.name === c.to.port);
      if (!out || !inp || out.artifact === undefined || inp.artifact === undefined) return;
      if (out.artifact !== inp.artifact) {
        ctx.report('C13', { ...connAt(wf, wi, ci), port: inp.name }, `"${from.name}" sends ${a(out.artifact)} into "${inp.name}" of "${to.name}", which takes ${a(inp.artifact)}. Connect matching types.`);
      }
    });

    // C14 (warning): authored outputs nothing reads.
    for (const s of g.steps) {
      if (s.kind === 'check' || s.kind === 'gate') continue;
      for (const p of s.outputs ?? []) {
        const read = wf.connections.some((c) => c.from.step === s.id && c.from.port === p.name);
        if (!read) ctx.report('C14', { ...stepAt(wf, wi, s), port: p.name }, `Output "${p.name}" of "${s.name}" goes nowhere. Connect it or remove it.`);
      }
    }

    // C27: reachable from a Trigger over starting connections and loops.
    const moving = [...STARTING_KINDS, 'loop'] as const;
    if (triggers.length) {
      const seen = reachable(g, triggers.map((t) => t.id), moving);
      for (const s of g.steps) {
        if (s.kind !== 'trigger' && !seen.has(s.id)) {
          ctx.report('C27', stepAt(wf, wi, s), `${q(g, s.id)} can never start: nothing hands off to it. Connect it from an earlier step.`);
        }
      }
    }

    // F5 (warning): every step reaches an End.
    if (ends.length) {
      const ok = reaching(g, ends.map((e) => e.id), moving);
      for (const s of g.steps) {
        if (!ok.has(s.id)) ctx.report('F5', stepAt(wf, wi, s), `Nothing after ${q(g, s.id)} leads to an End; the run would stop there.`);
      }
    }

    // F6: cycles of starting connections.
    for (const cyc of cyclesOf(g)) {
      const names = [...cyc.path, must(cyc.path[0], 'cyc.path[0]')].map((id) => must(g.byId.get(id), 'g.byId.get(id)').name).join(' → ');
      const ci = wf.connections.indexOf(cyc.closing);
      ctx.report('F6', connAt(wf, wi, ci), `${names} form a cycle that is not a loop. Make the connection back a loop with a number of tries.`, { action: 'set-max-attempts' });
    }
  }
}
