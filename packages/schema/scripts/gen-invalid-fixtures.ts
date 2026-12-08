/**
 * Writes fixtures/invalid/<rule>-<what>.json: one small workflow per validation rule
 * (docs/04-architecture.md §3), each a single mutation of a minimal valid base, so that
 * validate() reports exactly that rule id and nothing else.
 *   fixtures/invalid/*.json           error rules (flowbench validate exits 1)
 *   fixtures/invalid/warnings/*.json  warning rules (they compile; exit 0 with the warning)
 * Run: npm run fixtures -w @flowbench/schema
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AgentStep, Connection, Step, TriggerStep, Workflow, WorkflowFile } from '../src/types.js';
import { must } from '../test/must.js';

const dir = fileURLToPath(new URL('../../../fixtures/invalid/', import.meta.url));

/** The §2 example of docs/04-architecture.md: Ship → Plan → Approve plan → Done, reject loops back. */
function base(): WorkflowFile {
  return {
    format: 'flowbench.workflow/v1',
    root: 'ship',
    harness: { name: 'ship', version: '0.1.0', description: 'Ticket to reviewed PR' },
    params: [{ name: 'test_command', scope: 'target', value: 'npm test', description: 'Runs the tests' }],
    library: {
      skills: [],
      rules: [],
      scripts: [],
      agents: [
        {
          name: 'planner',
          description: 'Turns a ticket into a plan',
          model: 'sonnet',
          system: 'You plan changes. Read the ticket and the code, then write the plan.',
          tools: ['Read', 'Grep', 'Glob', 'Write'],
        },
      ],
      artifacts: [
        { name: 'ticket', format: 'markdown', description: 'The request' },
        { name: 'plan', format: 'markdown', description: 'Steps to build' },
      ],
    },
    workflows: [
      {
        id: 'ship',
        name: 'Ship a ticket',
        description: '',
        steps: [
          { id: 'start', kind: 'trigger', name: 'Ship', on: 'manual', argumentHint: '<ticket>', outputs: [{ name: 'ticket', artifact: 'ticket' }] },
          {
            id: 'plan',
            kind: 'agent',
            name: 'Plan',
            agent: 'planner',
            task: 'Write the plan.',
            inputs: [{ name: 'ticket', artifact: 'ticket' }],
            outputs: [{ name: 'plan', artifact: 'plan' }],
            doneWhen: [{ text: 'Every criterion has a step', judgedBy: 'approve' }],
          },
          { id: 'approve', kind: 'gate', name: 'Approve plan', question: 'Build this plan?', inputs: [{ name: 'plan', artifact: 'plan' }] },
          { id: 'done', kind: 'end', name: 'Done', inputs: [{ name: 'plan', artifact: 'plan' }] },
        ],
        connections: [
          { id: 'c1', kind: 'handoff', from: { step: 'start', port: 'ticket' }, to: { step: 'plan', port: 'ticket' } },
          { id: 'c2', kind: 'handoff', from: { step: 'plan', port: 'plan' }, to: { step: 'approve', port: 'plan' } },
          { id: 'c3', kind: 'handoff', from: { step: 'approve', port: 'approve' }, to: { step: 'done', port: 'plan' } },
          { id: 'c4', kind: 'loop', from: { step: 'approve', port: 'reject' }, to: { step: 'plan', port: 'ticket' }, maxAttempts: 3 },
        ],
      },
    ],
  };
}

const wf = (f: WorkflowFile, i = 0): Workflow => must(f.workflows[i], `workflow ${String(i)}`);
const step = (f: WorkflowFile, id: string, i = 0): Step => must(wf(f, i).steps.find((s) => s.id === id), `step ${id}`);
const agent = (f: WorkflowFile, id: string, i = 0): AgentStep => {
  const s = step(f, id, i);
  if (s.kind !== 'agent') throw new Error(`step ${id} is not an agent step`);
  return s;
};
const trigger = (f: WorkflowFile, id: string, i = 0): TriggerStep => {
  const s = step(f, id, i);
  if (s.kind !== 'trigger') throw new Error(`step ${id} is not a trigger`);
  return s;
};
const conn = (f: WorkflowFile, id: string, i = 0): Connection => must(wf(f, i).connections.find((c) => c.id === id), `connection ${id}`);
const h = (id: string, from: [string, string?], to: [string, string?], kind: Connection['kind'] = 'handoff'): Connection => ({
  id,
  kind,
  from: from[1] ? { step: from[0], port: from[1] } : { step: from[0] },
  to: to[1] ? { step: to[0], port: to[1] } : { step: to[0] },
});
const agentStep = (id: string, name: string, inPort: string, inArt: string, outPort: string, outArt: string): AgentStep => ({
  id,
  kind: 'agent',
  name,
  agent: 'planner',
  task: `Do the ${name.toLowerCase()} work.`,
  inputs: [{ name: inPort, artifact: inArt }],
  outputs: [{ name: outPort, artifact: outArt }],
});

/** Insert a pass/fail check "Lint" between Plan and Approve plan (valid with its fail loop). */
function withCheck(f: WorkflowFile, failLoop = true): WorkflowFile {
  f.library.scripts.push({ name: 'lint', description: 'Lints the plan', runtime: 'bash', body: 'test -s "$1"\n' });
  wf(f).steps.splice(2, 0, { id: 'lint', kind: 'check', name: 'Lint plan', script: 'lint', args: ['{{in.in}}'] });
  conn(f, 'c2').to = { step: 'lint', port: 'in' };
  wf(f).connections.push(h('c5', ['lint', 'pass'], ['approve', 'plan']));
  if (failLoop) wf(f).connections.push({ ...h('c6', ['lint', 'fail'], ['plan', 'ticket'], 'loop'), maxAttempts: 2 });
  return f;
}

/** Add a nested workflow "inner": called trigger (ticket) → Draft (planner) → End (plan). */
function withInner(f: WorkflowFile): WorkflowFile {
  f.workflows.push({
    id: 'inner',
    name: 'Draft',
    description: '',
    steps: [
      { id: 'begin', kind: 'trigger', name: 'Begin', on: 'called', outputs: [{ name: 'ticket', artifact: 'ticket' }] },
      agentStep('draft', 'Draft', 'ticket', 'ticket', 'plan', 'plan'),
      { id: 'end', kind: 'end', name: 'End', inputs: [{ name: 'plan', artifact: 'plan' }] },
    ],
    connections: [h('i1', ['begin', 'ticket'], ['draft', 'ticket']), h('i2', ['draft', 'plan'], ['end', 'plan'])],
  });
  return f;
}

type Case = { file: string; warning?: boolean; make: (f: WorkflowFile) => unknown };

const cases: Case[] = [
  { file: 's0-wrong-format', make: (f) => ({ ...f, format: 'flowbench.workflow/v0' }) },
  { file: 'f1-unknown-agent', make: (f) => void (agent(f, 'plan').agent = 'planer') },
  { file: 'c16-duplicate-connection-id', make: (f) => void (conn(f, 'c4').id = 'c3') },
  { file: 'f2-duplicate-artifact-name', make: (f) => void f.library.artifacts.push({ name: 'plan', format: 'json', description: 'Another plan' }) },
  {
    file: 'f3-skill-clashes-with-command',
    make: (f) => {
      f.library.skills.push({ name: 'ship', description: 'How we ship', instructions: 'Ship carefully.' });
      must(f.library.agents[0], 'f.library.agents[0]').skills = ['ship'];
      trigger(f, 'start').command = 'ship';
    },
  },
  { file: 'f4-agent-named-like-builtin', warning: true, make: (f) => {
      must(f.library.agents[0], 'f.library.agents[0]').name = 'explore';
      agent(f, 'plan').agent = 'explore';
    } },
  { file: 'c26-root-trigger-called', make: (f) => void (trigger(f, 'start').on = 'called') },
  {
    file: 'c26-two-triggers',
    make: (f) => {
      wf(f).steps.splice(1, 0, { id: 'setup', kind: 'trigger', name: 'Setup', on: 'manual', command: 'setup', argumentHint: '<ticket>', outputs: [{ name: 'ticket', artifact: 'ticket' }] });
      wf(f).steps.splice(2, 0, agentStep('prepare', 'Prepare', 'ticket', 'ticket', 'plan', 'plan'));
      wf(f).steps.splice(3, 0, { id: 'ready', kind: 'end', name: 'Ready', inputs: [{ name: 'plan', artifact: 'plan' }] });
      wf(f).connections.push(h('c5', ['setup', 'ticket'], ['prepare', 'ticket']), h('c6', ['prepare', 'plan'], ['ready', 'plan']));
    },
  },
  { file: 'c25-trigger-with-input', make: (f) => void (step(f, 'start').inputs = [{ name: 'seed', artifact: 'ticket', required: false }]) },
  { file: 'c12-input-not-connected', make: (f) => void must(step(f, 'plan').inputs, 'step(f, \'plan\').inputs').push({ name: 'notes', artifact: 'plan' }) },
  { file: 'c13-artifact-type-mismatch', make: (f) => void (must(must(step(f, 'plan').inputs, 'step(f, \'plan\').inputs')[0], 'step(f, \'plan\').inputs[0]').artifact = 'plan') },
  { file: 'c14-output-goes-nowhere', warning: true, make: (f) => void must(step(f, 'plan').outputs, 'step(f, \'plan\').outputs').push({ name: 'notes', artifact: 'plan' }) },
  {
    file: 'c27-step-never-starts',
    make: (f) => {
      wf(f).steps.splice(3, 0, { id: 'tidy', kind: 'agent', name: 'Tidy', agent: 'planner', task: 'Tidy up.' });
      wf(f).connections.push(h('c5', ['tidy'], ['done'], 'after'));
    },
  },
  {
    file: 'f5-step-reaches-no-end',
    warning: true,
    make: (f) => {
      wf(f).steps.splice(3, 0, { id: 'notify', kind: 'agent', name: 'Notify', agent: 'planner', task: 'Tell the team.' });
      wf(f).connections.push(h('c5', ['plan'], ['notify'], 'after'));
    },
  },
  { file: 'f6-cycle-without-loop', make: (f) => void wf(f).connections.push(h('c5', ['approve'], ['plan'], 'after')) },
  { file: 'c2-loop-without-max-attempts', make: (f) => {
      delete conn(f, 'c4').maxAttempts;
    } },
  { file: 'c1-loop-from-agent-step', make: (f) => void wf(f).connections.push({ ...h('c5', ['plan', 'plan'], ['plan', 'ticket'], 'loop'), maxAttempts: 2 }) },
  {
    file: 'f7-loop-from-check-pass',
    make: (f) => {
      withCheck(f);
      wf(f).connections.push({ ...h('c7', ['lint', 'pass'], ['plan', 'ticket'], 'loop'), maxAttempts: 2 });
    },
  },
  { file: 'f8-check-fail-unconnected', make: (f) => void withCheck(f, false) },
  { file: 'c22-gate-decision-unwired', make: (f) => void (wf(f).connections = wf(f).connections.filter((c) => c.id !== 'c4')) },
  { file: 'c21-fanout-on-handoff', make: (f) => void (conn(f, 'c1').fanOut = 2) },
  {
    file: 'f35-kept-session-in-worktree',
    make: (f) => {
      agent(f, 'plan').session = 'keep';
      must(f.library.agents[0], 'f.library.agents[0]').workspace = 'worktree';
    },
  },
  {
    file: 'f36-kept-session-no-loop',
    warning: true,
    make: (f) => {
      agent(f, 'plan').session = 'keep';
      // the loop goes back to the gate itself, never over Plan
      conn(f, 'c4').to = { step: 'approve', port: 'plan' };
    },
  },
  {
    file: 'f9-foreach-unknown-output',
    make: (f) => {
      const c = conn(f, 'c1');
      c.kind = 'dispatch';
      c.forEach = 'items';
    },
  },
  {
    file: 'f10-dispatch-too-deep',
    make: (f) => {
      const chain = ['d1', 'd2', 'd3', 'd4'];
      wf(f).steps.splice(1, 0, ...chain.map((id, i) => agentStep(id, `Split ${i + 1}`, 'ticket', 'ticket', 'ticket', 'ticket')));
      const c1 = conn(f, 'c1');
      c1.kind = 'dispatch';
      c1.to = { step: 'd1', port: 'ticket' };
      chain.slice(1).forEach((id, i) => wf(f).connections.push({ ...h(`c${5 + i}`, [must(chain[i], 'chain[i]'), 'ticket'], [id, 'ticket'], 'dispatch') }));
      wf(f).connections.push(h('c8', ['d4', 'ticket'], ['plan', 'ticket']));
    },
  },
  { file: 'c18-peer-not-agent-step', make: (f) => void (agent(f, 'plan').peers = ['approve']) },
  {
    file: 'c19-peers-also-connected',
    make: (f) => {
      wf(f).steps.splice(2, 0, agentStep('review', 'Review', 'plan', 'plan', 'plan', 'plan'));
      conn(f, 'c2').to = { step: 'review', port: 'plan' };
      wf(f).connections.push(h('c5', ['review', 'plan'], ['approve', 'plan']));
      agent(f, 'plan').peers = ['review'];
    },
  },
  {
    file: 'c29-workflow-contains-itself',
    make: (f) => {
      withInner(f);
      const inner = wf(f, 1);
      inner.steps.splice(2, 0, {
        id: 'again',
        kind: 'workflow',
        name: 'Again',
        workflow: 'inner',
        inputs: [{ name: 'ticket', artifact: 'ticket' }],
        outputs: [{ name: 'plan', artifact: 'plan' }],
      });
      inner.connections.push(h('i3', ['begin', 'ticket'], ['again', 'ticket']), h('i4', ['again', 'plan'], ['end', 'plan']));
    },
  },
  {
    file: 'c24-script-writes-unknown-port',
    make: (f) => {
      f.library.scripts.push({ name: 'stamp', description: 'Stamps the plan', runtime: 'bash', body: 'cp "$1" "$2"\n' });
      wf(f).steps.splice(2, 0, {
        id: 'stamp',
        kind: 'script',
        name: 'Stamp',
        script: 'stamp',
        args: ['{{in.plan}}', '{{out.plan}}'],
        inputs: [{ name: 'plan', artifact: 'plan' }],
        outputs: [{ name: 'plan', artifact: 'plan' }],
        writes: { log: 'stdout' },
      });
      conn(f, 'c2').to = { step: 'stamp', port: 'plan' };
      wf(f).connections.push(h('c5', ['stamp', 'plan'], ['approve', 'plan']));
    },
  },
  {
    file: 'f29-inputs-disagree-on-type',
    make: (f) => {
      const approve = step(f, 'approve');
      approve.inputs = [{ name: 'plan' }];
      wf(f).connections.push(h('c5', ['start', 'ticket'], ['approve', 'plan']));
    },
  },
  { file: 'f30-two-blocks-one-name', warning: true, make: (f) => void (step(f, 'approve').name = 'plan') },
  { file: 'f12-judged-by-earlier-step', make: (f) => void (must(must(agent(f, 'plan').doneWhen, 'agent(f, \'plan\').doneWhen')[0], 'agent(f, \'plan\').doneWhen[0]').judgedBy = 'start') },
  { file: 'c4-unknown-param', make: (f) => void (agent(f, 'plan').task = 'Write the plan and link it in {{tracker}}.') },
  { file: 'f13-absolute-artifact-path', make: (f) => void (must(f.library.artifacts[1], 'f.library.artifacts[1]').path = '/tmp/plan.md') },
  { file: 'f14-unknown-model', make: (f) => void (must(f.library.agents[0], 'f.library.agents[0]').model = 'gpt-5') },
  { file: 'f15-unknown-tool', warning: true, make: (f) => void (must(f.library.agents[0], 'f.library.agents[0]').tools = ['Read', 'Grepp', 'Glob', 'Write']) },
  {
    file: 'f16-schedule-trigger',
    warning: true,
    make: (f) => {
      const t = trigger(f, 'start');
      t.on = 'schedule';
      t.schedule = '0 3 * * *';
      t.name = 'Nightly';
    },
  },
  {
    file: 'f17-message-to-finished-step',
    warning: true,
    make: (f) => {
      must(step(f, 'plan').inputs, 'step(f, \'plan\').inputs').push({ name: 'feedback', artifact: 'plan', required: false });
      wf(f).steps.splice(3, 0, agentStep('notes', 'Notes', 'plan', 'plan', 'plan', 'plan'));
      conn(f, 'c3').to = { step: 'notes', port: 'plan' };
      wf(f).connections.push(h('c5', ['notes', 'plan'], ['done', 'plan']), h('c6', ['notes', 'plan'], ['plan', 'feedback'], 'message'));
    },
  },
];

rmSync(dir, { recursive: true, force: true });
mkdirSync(`${dir}warnings`, { recursive: true });
for (const c of cases) {
  const f = base();
  const out = c.make(f);
  const doc = out && typeof out === 'object' ? out : f;
  const path = `${dir}${c.warning ? 'warnings/' : ''}${c.file}.json`;
  writeFileSync(path, JSON.stringify(doc, null, 2) + '\n');
}
console.log(`wrote ${cases.length} fixtures: ${readdirSync(dir).length - 1} errors + ${readdirSync(`${dir}warnings`).length} warnings`);
