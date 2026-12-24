/** T08 web editor: store, derived canvas, wire refusal, layout, Library ops, validate feed. */
import { asShown } from '../../src/store/names';
import { validate, workflowPorts } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { beforeEach, describe, expect, it } from 'vitest';
import { probeConnection } from '../../src/canvas/connect';
import { buildFlow, layoutOverlaps, positionsOf } from '../../src/canvas/derive';
import { estimatedSizes } from '../../src/canvas/derive';
import { tidy } from '../../src/canvas/layout';
import { libraryRows } from '../../src/library/LibraryList';
import { createEditor, currentWorkflow, HISTORY_MAX, installEditor } from '../../src/store/editor';
import { addStep, addWorkflow, nestedPorts, removeStep, renameEntity, slugify, portify, trailTo, usagesOf, wfOf } from '../../src/store/ops';
import { exampleDoc } from '../../src/store/persist';
import { href, hrefWith, parseLocation, parseRoute, parseSelection, setProjectScope } from '../../src/store/route';
import { pickOptions } from '../../src/ui/Picker';
import { createDiagFeed, diagnose, forStep } from '../../src/validate/diagnostics';
import { applyFix, fixLabel } from '../../src/validate/fixes';

let doc: WorkflowFile;
beforeEach(() => {
  doc = exampleDoc();
});

describe('store: doc, history, ui', () => {
  it('edits are undoable and redoable; a new edit clears redo', () => {
    const st = createEditor(doc);
    st.getState().edit((d) => (d.harness.description = 'one'));
    st.getState().edit((d) => (d.harness.description = 'two'));
    expect(st.getState().past).toHaveLength(2);
    st.getState().undo();
    expect(st.getState().doc.harness.description).toBe('one');
    st.getState().redo();
    expect(st.getState().doc.harness.description).toBe('two');
    st.getState().undo();
    st.getState().edit((d) => (d.harness.description = 'three'));
    expect(st.getState().future).toHaveLength(0);
  });

  it('never mutates the previous doc (history holds real snapshots)', () => {
    const st = createEditor(doc);
    const before = st.getState().doc;
    st.getState().edit((d) => (d.workflows[0]!.name = 'Changed'));
    expect(before.workflows[0]!.name).toBe('Spec to tested change');
  });

  it('keystrokes in one field fold into one undo step', () => {
    let t = 0;
    const st = createEditor(doc, { now: () => t });
    for (const v of ['a', 'ab', 'abc']) {
      t += 100;
      st.getState().edit((d) => (d.harness.description = v), 'desc');
    }
    expect(st.getState().past).toHaveLength(1);
    t += 5000;
    st.getState().edit((d) => (d.harness.description = 'later'), 'desc');
    expect(st.getState().past).toHaveLength(2);
  });

  it(`keeps at most ${HISTORY_MAX} undo steps`, () => {
    const st = createEditor(doc);
    for (let i = 0; i < HISTORY_MAX + 20; i++) st.getState().edit((d) => (d.harness.description = String(i)));
    expect(st.getState().past).toHaveLength(HISTORY_MAX);
  });

  it('undo drops a selection that no longer exists', () => {
    const st = createEditor(doc);
    let id = '';
    st.getState().edit((d) => (id = addStep(d, 'ship', 'gate')));
    st.getState().select({ kind: 'step', id });
    st.getState().undo();
    expect(st.getState().ui.selection).toBeNull();
  });

  it('goToStep opens the workflow, selects and asks the canvas to centre', () => {
    const st = createEditor(doc);
    st.getState().goToStep('build', 'implement');
    expect(currentWorkflow(st.getState())).toBe('build');
    expect(st.getState().ui.selection).toEqual({ kind: 'step', id: 'implement' });
    expect(st.getState().ui.focus?.step).toBe('implement');
  });
});

describe('routes', () => {
  it('parses and formats every screen', () => {
    for (const h of ['#/workflow/build', '#/library/skills', '#/library/agent/planner', '#/library/agent/planner/edit', '#/compile', '#/dress'])
      expect(href(parseRoute(h))).toBe(h);
    // Dress is #/dress (sidebar word = title = route); the old #/export still opens it.
    expect(parseRoute('#/export')).toEqual({ screen: 'export' });
    // A hash nothing answers is a not-found page, not another page under the wrong URL.
    expect(parseRoute('#/workflows')).toEqual({ screen: 'notfound', path: 'workflows' });
    expect(href(parseRoute('#/workflows'))).toBe('#/workflows');
    // The landing page is the project's home.
    expect(parseRoute('')).toEqual({ screen: 'home' });
    expect(parseRoute('#/library/nope')).toEqual({ screen: 'library', tab: 'agent' });
    // The old Project page was the project's settings.
    expect(parseRoute('#/project')).toEqual({ screen: 'project' });
  });

  it('scopes every project page under #/p/<project>; the unscoped forms still parse', () => {
    const scoped = ['#/p/ship', '#/p/ship/workflow/ship/build', '#/p/ship/library/skills', '#/p/ship/library/agent/planner', '#/p/ship/compile', '#/p/ship/dress', '#/p/ship/settings', '#/p/ship/versions', '#/p/ship/versions/3', '#/p/ship/versions/3/vs/1'];
    for (const h of scoped) {
      const { project, route } = parseLocation(h);
      expect(project).toBe('ship');
      expect(href(route, 'ship')).toBe(h);
    }
    expect(parseLocation('#/p/data/settings').route).toEqual({ screen: 'project' });
    // Outside a project, settings are the Assistant's; Projects is not in a project either.
    expect(parseLocation('#/settings')).toEqual({ project: null, route: { screen: 'settings' } });
    expect(href({ screen: 'settings' }, 'ship')).toBe('#/settings');
    expect(href({ screen: 'projects' }, 'ship')).toBe('#/projects');
    // New project lands on the list with the name field focused.
    expect(parseLocation('#/projects/new').route).toEqual({ screen: 'projects', create: true });
    expect(href({ screen: 'projects', create: true }, 'ship')).toBe('#/projects/new');
    expect(parseLocation('#/p/ship/versions/3/vs/1').route).toEqual({ screen: 'version', n: 3, vs: 1 });
    expect(parseLocation('#/p/ship/versions/latest').route.screen).toBe('notfound');
    // ADR-0067: one proposal beside the draft
    expect(parseLocation('#/p/ship/versions/proposal/tighter-review').route).toEqual({ screen: 'proposal', name: 'tighter-review' });
    expect(href({ screen: 'proposal', name: 'tighter-review' }, 'ship')).toBe('#/p/ship/versions/proposal/tighter-review');
    expect(parseLocation('#/p/ship/versions/proposal').route.screen).toBe('notfound');
    expect(parseLocation('#/p/ship/versions/proposal/a/b').route.screen).toBe('notfound');
    // Not-found inside a project keeps the project.
    expect(parseLocation('#/p/ship/nope').route).toEqual({ screen: 'notfound', path: 'nope', scoped: true });
    expect(href(parseLocation('#/p/ship/nope').route, 'ship')).toBe('#/p/ship/nope');
    // A compiled file's address survives, with or without a target.
    expect(parseLocation('#/p/ship/compile/codex/AGENTS.md').route).toEqual({ screen: 'compile', target: 'codex', file: 'AGENTS.md' });
    for (const h of ['#/p/ship/compile/.claude/agents/planner.md', '#/p/ship/compile/codex/AGENTS.md']) expect(href(parseLocation(h).route, 'ship')).toBe(h);
    // A selection rides on the workflow's address and does not change the route.
    expect(parseLocation('#/p/ship/workflow/ship/build/step/implement').route).toEqual({ screen: 'workflow', workflow: 'build', via: ['ship'] });
    expect(parseSelection('#/p/ship/workflow/ship/build/step/implement')).toEqual({ kind: 'step', id: 'implement' });
    expect(parseSelection('#/p/ship/workflow/ship/wire/r3')).toEqual({ kind: 'connection', id: 'r3' });
    expect(parseSelection('#/p/ship/workflow/ship')).toBeNull();
    expect(hrefWith({ screen: 'workflow', workflow: 'ship' }, { kind: 'connection', id: 'r3' }, 'ship')).toBe('#/p/ship/workflow/ship/wire/r3');
    // An old link means the open project: written for it once a scope is known.
    expect(parseLocation('#/workflow/build')).toEqual({ project: null, route: { screen: 'workflow', workflow: 'build' } });
    setProjectScope(() => 'p1');
    try {
      expect(href(parseRoute('#/workflow/build'))).toBe('#/p/p1/workflow/build');
      expect(href(parseRoute('#/project'))).toBe('#/p/p1/settings');
      expect(href(parseRoute(''))).toBe('#/p/p1');
    } finally {
      setProjectScope(() => '');
    }
  });
});

describe('canvas: derived nodes and edges', () => {
  it('draws every block and connection of the open workflow', () => {
    const { nodes, edges } = buildFlow(doc, 'ship', validate(doc));
    expect(nodes).toHaveLength(8);
    expect(edges).toHaveLength(13);
    const plan = nodes.find((n) => n.id === 'plan')!.data;
    expect(plan.main).toEqual({ kind: 'agent', name: 'planner' });
    expect(plan.refs.map((r) => r.name)).toContain('write-plan');
    expect(plan.outputs.map((p) => p.name)).toEqual(['plan', 'tasks']);
  });

  it('typed wires carry the artifact; an After within one column is a vertical link; loops run over the row', () => {
    const { edges, nodes } = buildFlow(doc, 'ship', []);
    const tasks = edges.find((e) => e.data!.conn.from.port === 'tasks')!;
    expect(tasks.data!.artifact).toBe('task-list');
    expect(tasks.sourceHandle).toBe('out:tasks');
    const after = edges.find((e) => e.data!.kind === 'after')!;
    // Summarize waits under Approve change in one column: the After runs straight up between them
    expect([after.sourceHandle, after.targetHandle]).toEqual(['ctl-out-t', 'ctl-in-b']);
    expect(after.data!.vertical).toBe(true);
    const loop = edges.find((e) => e.data!.kind === 'loop')!;
    const top = Math.min(...nodes.map((n) => n.position.y));
    expect(loop.data!.around).toBeLessThan(top);
  });

  it('a dispatch receiver is a stack; a backward message runs under the row', () => {
    const { nodes, edges } = buildFlow(doc, 'build', []);
    expect(nodes.find((n) => n.id === 'implement')!.data.stack).toEqual({ parallel: 3, forEach: 'tasks' });
    // pad-like's note joins two blocks of one column (Write tests under Implement): it runs round
    // under them, never through a card
    const note = edges.find((e) => e.data!.kind === 'message')!.data!.around!;
    expect(note).toBeGreaterThan(Math.max(...nodes.map((n) => n.position.y)));
    // a backward message (Implement → Write tests) runs under the row
    const d = structuredClone(doc);
    const b = wfOf(d, 'build')!;
    const impl = b.steps.find((s) => s.id === 'implement')!;
    const wt = b.steps.find((s) => s.id === 'write-tests')!;
    if (impl.kind === 'agent') impl.outputs = [...(impl.outputs ?? []), { name: 'question', artifact: 'note' }];
    if (wt.kind === 'agent') wt.inputs = [...(wt.inputs ?? []), { name: 'question', artifact: 'note', required: false }];
    b.connections.push({ id: 'back', kind: 'message', from: { step: 'implement', port: 'question' }, to: { step: 'write-tests', port: 'question' } });
    const back = buildFlow(d, 'build', []);
    const msg = back.edges.find((e) => e.data!.kind === 'message' && e.id.includes('back'))!;
    expect(msg.data!.around).toBeGreaterThan(Math.max(...back.nodes.map((n) => n.position.y)));
  });

  it('pins problems to blocks (badge counts)', () => {
    const d = structuredClone(doc);
    const spec = wfOf(d, 'ship')!.steps.find((s) => s.id === 'spec')!;
    if (spec.kind === 'agent') spec.agent = 'nobody';
    const diags = validate(d);
    const node = buildFlow(d, 'ship', diags).nodes.find((n) => n.id === 'spec')!;
    expect(node.data.errors).toBeGreaterThan(0);
    expect(node.data.main?.missing).toBe(true);
    expect(forStep(diags, 'ship', 'spec').some((x) => x.rule === 'F1')).toBe(true);
  });
});

describe('canvas: refuse bad wires while drawing (core checks)', () => {
  const w = (source: string, sp: string | null, target: string, tp: string | null) => ({ source, target, sourceHandle: sp && `out:${sp}`, targetHandle: tp && `in:${tp}` });

  it('refuses a type mismatch (C13) with core’s message', () => {
    const p = probeConnection(doc, 'ship', w('start', 'request', 'plan', 'spec'), 'handoff');
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toMatch(/request|spec/);
  });

  it('refuses a cycle that is not a loop (F6)', () => {
    const p = probeConnection(doc, 'ship', w('plan', 'plan', 'build', 'plan'), 'handoff');
    expect(p.ok).toBe(false); // already connected
    const q = probeConnection(doc, 'ship', w('summarize', 'summary', 'spec', 'request'), 'handoff');
    expect(q.ok).toBe(false);
  });

  it('a hand-off drawn back from a gate decision becomes a loop with 3 tries', () => {
    const d = structuredClone(doc);
    const ship = wfOf(d, 'ship')!;
    ship.connections = ship.connections.filter((c) => !(c.kind === 'loop' && c.from.step === 'approve-spec'));
    const p = probeConnection(d, 'ship', w('approve-spec', 'reject', 'spec', 'request'), 'handoff');
    expect(p).toMatchObject({ ok: true, conn: { kind: 'loop', maxAttempts: 3 } });
  });

  it('refuses a second wire on one gate decision (C22) and self-wires', () => {
    expect(probeConnection(doc, 'ship', w('approve-spec', 'approve', 'done', 'change'), 'handoff').ok).toBe(false);
    expect(probeConnection(doc, 'ship', w('plan', 'plan', 'plan', 'spec'), 'handoff').ok).toBe(false);
  });

  it('accepts a matching new wire, and After between two blocks without ports', () => {
    expect(probeConnection(doc, 'ship', w('spec', 'spec', 'done', null), 'after')).toMatchObject({ ok: true, conn: { kind: 'after', from: { step: 'spec' }, to: { step: 'done' } } });
  });
});

describe('layout', () => {
  it('Tidy up places cards left to right without overlap', () => {
    for (const wf of asShown(doc).workflows) {
      const pos = tidy(wf, estimatedSizes(wf));
      expect(layoutOverlaps(wf, pos)).toBe(false);
      expect(pos.start!.x).toBeLessThan(pos[wf.steps[wf.steps.length - 1]!.id]!.x);
    }
  });

  it('a saved layout that is too tight for the cards is tidied for display', () => {
    const ship = wfOf(asShown(doc), 'ship')!;
    expect(layoutOverlaps(ship, ship.layout!.positions)).toBe(true);
    expect(layoutOverlaps(ship, positionsOf(ship))).toBe(false);
  });
});

describe('ops: blocks and Library', () => {
  it('adds a block with a picked agent and a unique id; removing it removes its wires and references', () => {
    const d = structuredClone(doc);
    const id = addStep(d, 'ship', 'agent', { agent: 'planner' });
    expect(id).toBe('planner');
    expect(validate(d).filter((x) => x.rule === 'S0')).toEqual([]);
    removeStep(d, 'ship', 'approve-change');
    const ship = wfOf(d, 'ship')!;
    expect(ship.connections.some((c) => c.from.step === 'approve-change' || c.to.step === 'approve-change')).toBe(false);
    const plan = ship.steps.find((s) => s.id === 'plan');
    expect(plan?.kind === 'agent' && plan.doneWhen?.some((x) => x.judgedBy === 'approve-change')).toBe(false);
  });

  it('a new nested workflow starts with a called Trigger and an End; its block ports follow it', () => {
    const d = structuredClone(doc);
    const id = addWorkflow(d, 'Review');
    expect(wfOf(d, id)!.steps.map((s) => s.kind)).toEqual(['trigger', 'end']);
    expect(nestedPorts(d, 'build')).toEqual({
      inputs: [
        { name: 'plan', artifact: 'plan' },
        { name: 'tasks', artifact: 'task-list' },
      ],
      outputs: [
        { name: 'change', artifact: 'diff' },
        { name: 'tests', artifact: 'test-suite' },
      ],
    });
    const shown = workflowPorts(wfOf(d, 'ship')!, d).get('build');
    expect(shown?.inputs.map((p) => [p.name, p.artifact])).toEqual([
      ['plan', 'plan'],
      ['tasks', 'task-list'],
    ]);
    expect(shown?.outputs.map((p) => [p.name, p.artifact])).toEqual([
      ['change', 'diff'],
      ['tests', 'test-suite'],
    ]);
  });

  it('renaming a Library entity follows every reference, so validation stays clean', () => {
    const d = structuredClone(doc);
    renameEntity(d, 'agent', 'planner', 'architect');
    renameEntity(d, 'artifact', 'task-list', 'tasks');
    renameEntity(d, 'script', 'run-tests', 'test-runner');
    renameEntity(d, 'skill', 'write-plan', 'planning');
    expect(validate(d).filter((x) => x.level === 'error')).toEqual([]);
    expect(usagesOf(d, 'agent', 'architect').map((u) => u.step)).toEqual(['plan']);
  });

  it('usage counts: direct, through the agent, and rules for every agent', () => {
    expect(usagesOf(doc, 'skill', 'write-plan').map((u) => u.via)).toEqual(['through planner']);
    expect(usagesOf(doc, 'artifact', 'task-list').length).toBeGreaterThan(1);
    expect(libraryRows(doc, 'agent').map((r) => r.name)).toEqual(['spec-writer', 'planner', 'test-designer', 'owner']);
    expect(libraryRows(doc, 'agent', 'tests').map((r) => r.name)).toEqual(['test-designer', 'owner']);
  });

  it('names are cleaned into slugs and port names', () => {
    expect(slugify('Write Spec!')).toBe('write-spec');
    expect(slugify('9 lives', 'agent')).toBe('agent-9-lives');
    expect(portify('Task List')).toBe('task_list');
  });

  it('breadcrumb trail from the root to a nested workflow', () => {
    expect(trailTo(doc, 'build')).toEqual(['ship', 'build']);
    expect(trailTo(doc, 'ship')).toEqual(['ship']);
  });

  it('a second workflow people start is a top of its own, never a child of the root', () => {
    const other = addWorkflow(doc, 'Bug triage', true);
    expect(trailTo(doc, other)).toEqual([other]);
    // a workflow only it runs is under it, not under the root
    const inner = addWorkflow(doc, 'Reproduce');
    addStep(doc, other, 'workflow', { workflow: inner });
    expect(trailTo(doc, inner)).toEqual([other, inner]);
    // a called workflow nothing runs yet is its own trail
    expect(trailTo(doc, addWorkflow(doc, 'Loose'))).toEqual(['loose']);
  });
});

describe('picker', () => {
  it('lists Library entities with what is already chosen marked; prefix matches first', () => {
    const opts = pickOptions(doc, 'ship', { kind: 'agent', exclude: ['planner'] }, 'p');
    expect(opts[0]!.value).toBe('planner');
    expect(opts.find((o) => o.value === 'planner')!.chosen).toBe(true);
    expect(pickOptions(doc, 'ship', { kind: 'workflow' }).map((o) => o.value)).toEqual(['build']);
    expect(pickOptions(doc, 'ship', { kind: 'step', steps: ['approve-spec'] })[0]).toMatchObject({ label: 'Approve spec', group: 'This workflow' });
  });

  it('picking an agent for a step: takes → gives per agent, the current one first and marked', () => {
    const opts = pickOptions(doc, 'ship', { kind: 'agent' }, '', 'plan');
    expect(opts[0]).toMatchObject({ value: 'planner', current: true, chosen: false });
    expect(opts[0]!.takes).toContain('spec');
    const writer = opts.find((o) => o.value === 'spec-writer')!;
    expect(writer.gives).toEqual(['spec']);
    expect(writer.fits).toBe(false);
  });
});

describe('validate in the browser', () => {
  it('the example is ready; diagnose memoises on the doc without layout', () => {
    expect(diagnose(doc).filter((d) => d.level === 'error')).toEqual([]);
    const moved = structuredClone(doc);
    wfOf(moved, 'ship')!.layout!.positions.start = { x: 999, y: 999 };
    expect(diagnose(moved)).toBe(diagnose(doc));
  });

  it('the feed shows the editor every finding but the to-dos, and keeps them for Compile', () => {
    const d = structuredClone(doc);
    const step = wfOf(d, 'ship')?.steps.find((x) => x.kind === 'agent');
    if (step?.kind !== 'agent') throw new Error('ship has an agent step');
    step.task = '';
    const st = createEditor(d);
    installEditor(st);
    const feed = createDiagFeed(st, 0);
    expect(feed.get().some((x) => x.rule === 'F32' && x.at.step === step.id)).toBe(true);
    expect(feed.shown().some((x) => x.rule === 'F32')).toBe(false);
    expect(feed.shown()).toBe(feed.shown());
  });

  it('the feed follows the store (debounced) and a Fix button applies a pick', () => {
    const d = structuredClone(doc);
    const loop = wfOf(d, 'ship')!.connections.find((c) => c.kind === 'loop')!;
    delete loop.maxAttempts;
    const st = createEditor(d);
    installEditor(st);
    const feed = createDiagFeed(st, 0);
    const c2 = feed.get().find((x) => x.rule === 'C2')!;
    expect(c2).toBeDefined();
    expect(fixLabel(c2)).toBe('Allow 3 tries');
    applyFix(c2);
    feed.flush();
    expect(feed.get().some((x) => x.rule === 'C2')).toBe(false);
    expect(st.getState().ui.selection).toEqual({ kind: 'connection', id: loop.id });
  });
});
