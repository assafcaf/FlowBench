import { describe, expect, it } from 'vitest';
import type { AgentStep, Connection, WorkflowFile } from '@flowbench/schema';
import { validate } from '../../src/index.js';
import { load, mini, padLike } from './helpers.js';
import { must } from '../../src/fault.js';

const rules = (f: unknown) => validate(f).map((d) => d.rule);
const base = () => {
  const f = mini();
  must(must(f.workflows[0], 'f.workflows[0]').connections.find((c) => c.id === 'c4'), 'f.workflows[0].connections.find((c) => c.id === \'c4\')').maxAttempts = 3;
  return f;
};
const conn = (f: WorkflowFile, id: string, wi = 0) => must(f.workflows[wi], 'f.workflows[wi]').connections.find((c) => c.id === id) as Connection;

describe('rule edges beyond the fixtures', () => {
  it('the base is valid', () => { expect(validate(base())).toEqual([]); });

  it('C27, F5: a loop reaches its onExhausted step when its tries run out, so an End only it leads to is valid', () => {
    const f = base();
    must(f.workflows[0], 'f.workflows[0]').steps.push({ id: 'gave-up', kind: 'end', name: 'Gave up' });
    conn(f, 'c4').onExhausted = 'gave-up';
    expect(validate(f)).toEqual([]);
  });

  it('F27: a command for an agent with no Bash, wherever it is written; a prohibition or a shell agent is fine', () => {
    const f = padLike();
    const lib = f.library;
    const agent = (n: string) => must(lib.agents.find((a) => a.name === n), n);
    const step = (wi: number, id: string) => must(must(f.workflows[wi], 'wf').steps.find((x) => x.id === id), id) as AgentStep;
    agent('spec-writer').system += ' Never run `git push`; do not use `npm publish`.';
    agent('planner').system += '\n\n```bash\n$ npm run lint\n```\n';
    lib.rules.push({ name: 'lint-first', text: 'Run `./scripts/lint.sh --fix` first.', appliesTo: ['planner', 'owner'] });
    step(0, 'spec').task += ' Then run `npx prettier -w .`.';
    lib.skills.push({ name: 'fmt', description: 'Formats', instructions: 'Use `node fmt.js`.' });
    step(0, 'spec').skills = ['fmt'];
    const d = validate(f).filter((x) => x.rule === 'F27');
    expect(d.map((x) => x.message.split(',')[0])).toEqual([
      'Its system prompt tells agent "planner" to run `npm run lint`',
      'Rule "lint-first" tells agent "planner" to run `./scripts/lint.sh --fix`',
      'The task of "Write spec" tells "Write spec" to run `npx prettier -w .`',
      'Skill "fmt" tells "Write spec" to run `node fmt.js`',
    ]);
    expect(d.every((x) => x.level === 'error')).toBe(true);
  });

  it('F27: outputs and questions need a way to write a file; what the step needs is never a denied tool', () => {
    const f = padLike();
    const lib = f.library;
    const agent = (n: string) => must(lib.agents.find((a) => a.name === n), n);
    agent('spec-writer').tools = ['Read', 'Grep'];
    agent('planner').workspace = 'readonly';
    agent('test-designer').workspace = 'readonly'; // it has Bash: it can still write
    agent('owner').disallowedTools = ['Skill', 'SendMessage'];
    const impl = must(must(f.workflows[1], 'build').steps.find((x) => x.id === 'implement'), 'implement') as AgentStep;
    impl.skills = ['write-plan'];
    impl.peers = ['write-tests'];
    const d = validate(f).filter((x) => x.rule === 'F27').map((x) => x.message);
    expect(d.some((m) => m.includes('"Write spec" may ask the person'))).toBe(true);
    expect(d.some((m) => /"Write spec" must write its outputs.*none of Write, Edit or Bash/.test(m))).toBe(true);
    expect(d.some((m) => /must write its outputs, but its agent "planner" works read-only and has no Bash/.test(m))).toBe(true);
    expect(d.some((m) => m.includes('"test-designer"'))).toBe(false);
    expect(d.some((m) => m.includes('denies the Skill tool'))).toBe(true);
    expect(d.some((m) => m.includes('denies the SendMessage tool'))).toBe(true);
  });

  it('F27: a tool server a step needs, or its agent\'s plugin uses, is never one its agent denies whole', () => {
    const f = padLike();
    const lib = f.library;
    const agent = (n: string) => must(lib.agents.find((a) => a.name === n), n);
    lib.plugins = [
      { name: 'jira', description: 'Jira', servers: [{ name: 'atlassian', transport: 'http', url: 'https://mcp.atlassian.com/v1/mcp' }], provides: ['tracker'] },
      { name: 'linear', description: 'Linear', servers: [{ name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp' }, { name: 'linear-docs', transport: 'http', url: 'https://mcp.linear.app/docs' }], provides: ['tracker'] },
    ];
    const plan = must(must(f.workflows[0], 'ship').steps.find((x) => x.id === 'plan'), 'plan') as AgentStep;
    plan.needs = ['tracker'];
    const planner = agent(plan.agent);
    const word = (d: ReturnType<typeof validate>) => d.filter((x) => x.rule === 'F27').map((x) => `${x.at.pointer} ${x.message}`);
    // one tool denied is the person's choice; none of these blocks the whole server
    planner.disallowedTools = ['mcp__tracker__delete_issue', 'mcp__other__*'];
    agent('owner').plugins = ['jira'];
    agent('owner').permissions = { deny: ['mcp__atlassian__deleteIssue'] };
    expect(word(validate(f)).filter((m) => /tracker|plugin/.test(m))).toEqual([]);
    // the whole server, in either rule form and either list; the second server of a pick too
    planner.disallowedTools = ['mcp__tracker-2'];
    agent('owner').permissions = { deny: ['mcp__atlassian__*'] };
    const d = word(validate(f));
    expect(d.some((m) => m.includes('/workflows/0/steps/3/needs "Plan" needs a tracker, but its agent') && m.includes('(mcp__tracker-2)'))).toBe(true);
    expect(d.some((m) => m.includes('plugins/0 Agent "owner" uses plugin "jira", but it denies its server\'s tools (mcp__atlassian__*)'))).toBe(true);
    expect(validate(f).filter((x) => x.rule === 'F27' && /tracker|plugin/.test(x.message)).every((x) => x.level === 'error')).toBe(true);
  });

  it('F26: every text an agent reads that names the platform\'s plumbing, and nothing else', () => {
    const f = padLike();
    must(f.library.skills[0], 'skill').instructions += '\nRun fb.sh config test_command first.';
    must(f.library.rules[0], 'rule').text += ' Check with bash .flowbench/bin/fb.sh path.';
    const plan = must(must(f.workflows[0], 'ship').steps.find((x) => x.id === 'plan'), 'plan') as AgentStep;
    plan.task += ' Ask fb.sh for the default branch.';
    must(plan.doneWhen?.[0], 'doneWhen').text += ' (see fb.sh)';
    // a script reading a setting through the run kit, and a word that only ends in fb.sh, are fine
    must(f.library.agents[0], 'agent').system += ' Keep notes in notes-fb.sh.md and myfb.sh.';
    const d = validate(f).filter((x) => x.rule === 'F26');
    expect(d.map((x) => x.at.pointer)).toEqual(['/library/skills/0/instructions', '/library/rules/0/text', '/workflows/0/steps/3/task', '/workflows/0/steps/3/doneWhen/0/text']);
    expect(d.every((x) => x.level === 'error')).toBe(true);
  });

  it('C2: out of range', () => {
    const f = base();
    conn(f, 'c4').maxAttempts = 25;
    expect(must(validate(f)[0], 'validate(f)[0]').message).toBe('The loop from "Approve plan" back to "Plan" allows 25 tries. Set a whole number from 1 to 20, or up to 100 with a token budget.');
  });

  it('F9: fanOut out of range; C21: attempts on a handoff', () => {
    const f = base();
    Object.assign(conn(f, 'c1'), { kind: 'dispatch', fanOut: 20 });
    expect(rules(f)).toEqual(['F9']);
    const g = base();
    conn(g, 'c1').maxAttempts = 2;
    expect(rules(g)).toEqual(['C21']);
  });

  it('C22: two connections on one decision', () => {
    const f = base();
    must(f.workflows[0], 'f.workflows[0]').connections.push({ id: 'c9', kind: 'handoff', from: { step: 'approve', port: 'approve' }, to: { step: 'done', port: 'plan' } });
    expect(validate(f).map((d) => d.message)).toEqual(['Decision "approve" of "Approve plan" has 2 connections. Keep one.']);
  });

  it('C13: an after with ports, a handoff without one', () => {
    const f = base();
    must(f.workflows[0], 'f.workflows[0]').connections.push({ id: 'c9', kind: 'after', from: { step: 'start', port: 'ticket' }, to: { step: 'plan' } });
    expect(rules(f)).toEqual(['C13']);
    const g = base();
    delete conn(g, 'c2').to.port;
    expect(rules(g)).toEqual(['C13', 'C12']); // the gate's input is then unfed too
  });

  it('C26: no End, a nested workflow with two Triggers', () => {
    const f = base();
    const wf = must(f.workflows[0], 'f.workflows[0]');
    wf.steps = wf.steps.filter((s) => s.id !== 'done');
    wf.connections = wf.connections.filter((c) => c.id !== 'c3');
    expect(rules(f)).toContain('C26');
    expect(must(validate(f).find((d) => d.rule === 'C26'), 'validate(f).find((d) => d.rule === \'C26\')').message).toBe('Workflow "Ship a ticket" has no End. Add an End block and connect it.');
    const p = padLike();
    const t = must(must(p.workflows[1], 'p.workflows[1]').steps[0], 'p.workflows[1].steps[0]');
    must(p.workflows[1], 'p.workflows[1]').steps.push({ ...structuredClone(t), id: 'again' });
    expect(rules(p)).toContain('C26');
  });

  it('F3/F4: a namespace clears the clash', () => {
    const f = base();
    f.library.skills.push({ name: 'start', description: 'x', instructions: 'y' });
    must(f.library.agents[0], 'f.library.agents[0]').skills = ['start'];
    expect(rules(f)).toEqual(['F3']);
    f.harness.namespace = 'fb-';
    // namespaced skill and command still collide (both get the prefix)
    expect(rules(f)).toEqual(['F3']);
    (must(f.workflows[0], 'f.workflows[0]').steps[0] as { command?: string }).command = 'ship';
    expect(rules(f)).toEqual([]);
    const g = base();
    (must(g.workflows[0], 'g.workflows[0]').steps[0] as { command?: string }).command = 'review';
    expect(rules(g)).toEqual(['F4']);
  });

  it('F10: a dispatched agent that dispatches keeps the Agent tool', () => {
    const p = padLike();
    const build = must(p.workflows[1], 'p.workflows[1]');
    build.steps.push({ id: 'helper', kind: 'agent', name: 'Helper', agent: 'planner', task: 'Help.', inputs: [{ name: 'change', artifact: 'diff' }] });
    must(p.library.agents.find((a) => a.name === 'owner'), 'p.library.agents.find((a) => a.name === \'owner\')').disallowedTools = ['Agent'];
    build.connections.push({ id: 'n9', kind: 'dispatch', from: { step: 'implement', port: 'change' }, to: { step: 'helper', port: 'change' } });
    build.connections.push({ id: 'n10', kind: 'after', from: { step: 'helper' }, to: { step: 'finish' } });
    expect(validate(p).map((d) => d.message)).toEqual(['"Implement" dispatches "Helper", but agent "owner" disallows the Agent tool. Remove Agent from its disallowed tools.']);
  });

  it('F12: a judge that runs before the step', () => {
    const p = padLike();
    must(must((must(p.workflows[0], 'p.workflows[0]').steps.find((s) => s.id === 'plan') as AgentStep).doneWhen, '(p.workflows[0].steps.find((s) => s.id === \'plan\') as AgentStep).doneWhen')[0], '(p.workflows[0].steps.find((s) => s.id === \'plan\') as AgentStep).doneWhen[0]').judgedBy = 'approve-spec';
    expect(validate(p).map((d) => d.message)).toEqual(['"Plan" is judged by "Approve spec", which runs before it. Pick a check or gate that comes after.']);
  });

  it('F12: a judge not wired yet is "not connected after it yet", not "before"', () => {
    const f = base();
    const wf = must(f.workflows[0], 'f.workflows[0]');
    wf.connections = wf.connections.filter((c) => c.id !== 'c2'); // plan → approve
    const f12 = validate(f).filter((d) => d.rule === 'F12');
    expect(f12.map((d) => d.message)).toEqual(['"Plan" is judged by "Approve plan", which is not connected after it yet. Connect "Plan" (or a step after it) to "Approve plan".']);
  });

  it('F1: a judge named before it is added says so', () => {
    const f = base();
    must(must((must(f.workflows[0], 'f.workflows[0]').steps.find((s) => s.id === 'plan') as AgentStep).doneWhen, '(f.workflows[0].steps.find((s) => s.id === \'plan\') as AgentStep).doneWhen')[0], '(f.workflows[0].steps.find((s) => s.id === \'plan\') as AgentStep).doneWhen[0]').judgedBy = 'review';
    expect(validate(f).map((d) => d.message)).toEqual(['"Plan" is judged by "review", which is not a step of this workflow yet. Add that check or gate (a judge may be named before it is added), or pick one that comes after: "approve".']);
  });

  it('C22: the first decision goes on, the others loop back', () => {
    const f = base();
    must(f.workflows[0], 'f.workflows[0]').connections = must(f.workflows[0], 'f.workflows[0]').connections.filter((c) => c.from.step !== 'approve');
    const c22 = validate(f).filter((d) => d.rule === 'C22').map((d) => d.message);
    expect(c22).toEqual([
      'Decision "approve" of "Approve plan" is not connected. Connect it (usually a handoff to the next step or an End).',
      'Decision "reject" of "Approve plan" is not connected. Connect it (usually a loop back).',
    ]);
  });

  it('F18: {item} in the path silences it', () => {
    const f = base();
    const c = conn(f, 'c1');
    c.kind = 'dispatch';
    c.forEach = 'ticket';
    expect(rules(f)).toEqual(['F18']);
    must(f.library.artifacts.find((a) => a.name === 'plan'), 'f.library.artifacts.find((a) => a.name === \'plan\')').path = '.work/runs/{run}/plan-{item}.md';
    expect(rules(f)).toEqual([]);
  });

  it('F19: a script that only runs a file the harness does not carry', () => {
    const f = base();
    f.library.scripts.push({ name: 'profile-proof', description: '', runtime: 'bash', body: 'set -euo pipefail\nexec .pad/scripts/profile-proof.sh "$@"\n' });
    const d = validate(f).filter((x) => x.rule === 'F19');
    expect(d.map((x) => [x.level, x.message])).toEqual([
      ['warning', 'Script "profile-proof" only runs .pad/scripts/profile-proof.sh, a file the harness does not carry, so it fails in every repository that lacks it. Put that file\'s content in the script body (in the Library: Edit, then Import a file).'],
    ]);
    must(f.library.scripts.at(-1), 'f.library.scripts.at(-1)').body = 'set -euo pipefail\nfor f in .pad/*; do test -s "$f"; done\n';
    expect(rules(f)).not.toContain('F19');
  });

  it('C4: compile param without value, target param in a script body', () => {
    const p = padLike();
    delete must(must(p.params, 'p.params')[1], 'p.params[1]').value;
    expect(rules(p)).toEqual(['C4']);
    const q = padLike();
    must(q.library.scripts[0], 'q.library.scripts[0]').body += 'echo {{test_command}}\n';
    expect(validate(q).map((d) => d.rule)).toEqual(['C4']);
  });

  it('F13: "..", .claude/, .work/runs without {run}', () => {
    for (const path of ['../plan.md', '.claude/plan.md', '.work/runs/plan.md']) {
      const f = base();
      must(f.library.artifacts[1], 'f.library.artifacts[1]').path = path;
      expect(rules(f), path).toEqual(['F13']);
    }
  });

  it('F15: hook events; MCP tools and Agent(...) forms are fine', () => {
    const p = padLike();
    const owner = must(p.library.agents.find((a) => a.name === 'owner'), 'p.library.agents.find((a) => a.name === \'owner\')');
    owner.tools = [...must(owner.tools, 'owner.tools'), 'mcp__github__create_pull_request', 'Agent(helper)'];
    expect(validate(p)).toEqual([]);
    must(must(owner.hooks, 'owner.hooks')[0], 'owner.hooks[0]').event = 'BeforeTool';
    expect(rules(p)).toEqual(['F15']);
  });

  it('F1: unknown port, unknown step, unknown workflow root', () => {
    const f = base();
    conn(f, 'c2').from.port = 'plna';
    expect(validate(f).filter((d) => d.level === 'error').map((d) => d.message)).toEqual(['Connection c2 starts at port "plna" of "Plan", which has no such output. Pick one of: "plan".']);
    const g = base();
    g.root = 'nope';
    expect(rules(g)).toContain('F1');
  });

  it('S0 stops before the semantic rules', () => {
    expect(rules({ format: 'flowbench.workflow/v1' })).toEqual(expect.arrayContaining(['S0']));
    expect(new Set(rules({ format: 'flowbench.workflow/v1' }))).toEqual(new Set(['S0']));
  });

  it('sorts errors first, then by workflow and step order', () => {
    const f = base();
    must(f.library.agents[0], 'f.library.agents[0]').tools = ['Grepp'];
    conn(f, 'c4').maxAttempts = 0;
    (must(f.workflows[0], 'f.workflows[0]').steps[1] as AgentStep).agent = 'nobody';
    const d = validate(f);
    expect(d.map((x) => [x.rule, x.level])).toEqual([['F1', 'error'], ['C2', 'error'], ['F15', 'warning']]);
  });
});

describe('started workflows and sub-workflows', () => {
  it('a workflow people start on its own can also run as a block', () => {
    const p = padLike();
    const t = must(p.workflows[1], 'p.workflows[1]').steps.find((s) => s.kind === 'trigger') as { on: string; command?: string };
    t.on = 'manual';
    t.command = 'build';
    expect(rules(p)).toEqual([]);
  });
  it('the main workflow can be started', () => {
    expect(validate(load('invalid/c26-root-trigger-called.json')).map((d) => d.message)).toEqual(['Trigger "Ship" is "called", but "Ship a ticket" is the main workflow, which people start. Make it started by people (a slash command).']);
  });
  it('a sub-workflow nothing uses is a warning', () => {
    const p = padLike();
    const sub = must(p.workflows[1], 'p.workflows[1]');
    for (const w of p.workflows) w.steps = w.steps.filter((s) => !(s.kind === 'workflow' && s.workflow === sub.id));
    expect(validate(p).some((d) => d.rule === 'F20')).toBe(true);
  });
});

describe('F21: nothing goes around a gate or a check', () => {
  const bypassed = () => load('invalid/f21-gate-bypassed.json');
  const drop = (f: WorkflowFile, id: string) => {
    const wf = must(f.workflows[0], 'f.workflows[0]');
    wf.connections = wf.connections.filter((c) => c.id !== id);
  };
  const messages = (f: WorkflowFile) => validate(f).filter((d) => d.rule === 'F21').map((d) => d.message);

  it('is an error on the connection that goes around; removing it is clean', () => {
    const d = validate(bypassed());
    expect(d.map((x) => [x.rule, x.level, x.at.connection])).toEqual([['F21', 'error', 'c5']]);
    const f = bypassed();
    drop(f, 'c5');
    const build = must(f.workflows[0], 'f.workflows[0]').steps.find((s) => s.id === 'build') as AgentStep;
    build.inputs = must(build.inputs, 'build.inputs').filter((p) => p.name !== 'draft');
    expect(validate(f)).toEqual([]);
  });

  it('names the steps on a longer way around', () => {
    const f = bypassed();
    const wf = must(f.workflows[0], 'f.workflows[0]');
    wf.steps.splice(3, 0, {
      id: 'sketch', kind: 'agent', name: 'Sketch', agent: 'planner', task: 'Sketch it.',
      inputs: [{ name: 'plan', artifact: 'plan' }], outputs: [{ name: 'plan', artifact: 'plan' }],
    } as AgentStep);
    conn(f, 'c5').to = { step: 'sketch', port: 'plan' };
    wf.connections.push({ id: 'c7', kind: 'handoff', from: { step: 'sketch', port: 'plan' }, to: { step: 'build', port: 'draft' } });
    expect(validate(f).map((d) => [d.rule, d.at.connection])).toEqual([['F21', 'c5']]);
    expect(messages(f)).toEqual(['"Plan" reaches "Build" through "Sketch" without going through Gate "Approve plan". Route it through the gate, or remove the connection.']);
  });

  it('an after connection goes around too (it starts the step)', () => {
    const f = bypassed();
    const wf = must(f.workflows[0], 'f.workflows[0]');
    drop(f, 'c5');
    must((wf.steps.find((s) => s.id === 'build') as AgentStep).inputs, '(wf.steps.find((s) => s.id === \'build\') as AgentStep).inputs').pop();
    wf.connections.push({ id: 'c5', kind: 'after', from: { step: 'plan' }, to: { step: 'build' } });
    expect(messages(f)).toHaveLength(1);
  });

  it('a Script · pass/fail is a guard like a gate', () => {
    const f = bypassed();
    const wf = must(f.workflows[0], 'f.workflows[0]');
    const gate = wf.steps.findIndex((s) => s.id === 'approve');
    f.library.scripts.push({ name: 'lint', description: 'Lints the plan', runtime: 'bash', body: 'test -s "$1"\n' });
    wf.steps[gate] = { id: 'approve', kind: 'check', name: 'Plan ok?', script: 'lint', args: ['{{in.in}}'] };
    conn(f, 'c2').to = { step: 'approve', port: 'in' };
    conn(f, 'c3').from = { step: 'approve', port: 'pass' };
    conn(f, 'c4').from = { step: 'approve', port: 'fail' };
    (wf.steps[1] as AgentStep).doneWhen = [];
    expect(messages(f)).toEqual(['"Plan" reaches "Build" without going through Script · pass/fail "Plan ok?". Route it through the pass/fail script, or remove the connection.']);
  });

  it('a loop back and an End that collects other outputs are no way around', () => {
    // base(): the reject decision loops back to Plan; the plan reaches the End only through the gate.
    expect(validate(base())).toEqual([]);
    // pad-like: Build hands its tests straight to Done while Approve change decides on the change.
    expect(validate(padLike())).toEqual([]);
  });
});
