import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { FileEntry, Manifest, PluginDef, WorkflowFile } from '@flowbench/schema';
import { compile, needHint, needKey, needsIn, planDress, runBindings, runPlan, sourceHash, stepTools, validate } from '../src/index.js';
import { envValue } from '../src/dress/text.js';
import { COMPILER_VERSION, KIT_STUB } from './kit-stub.js';
import { apply, repo } from './dress/helpers.js';
import { must } from '../src/fault.js';

const FIXTURES = fileURLToPath(new URL('../../../fixtures/', import.meta.url));
const base = (): WorkflowFile => JSON.parse(readFileSync(FIXTURES + 'pad-like/workflow.json', 'utf8')) as WorkflowFile;
const opts = { kit: KIT_STUB, compilerVersion: COMPILER_VERSION };

const JIRA: PluginDef = { name: 'jira', description: 'Jira issues', provides: ['tracker'], servers: [{ name: 'atlassian', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp' }] };
const LINEAR: PluginDef = { name: 'linear', description: 'Linear issues', provides: ['tracker'], servers: [{ name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp' }] };
const GITHUB: PluginDef = { name: 'github-issues', description: 'GitHub issues', provides: ['tracker'], servers: [{ name: 'github', transport: 'stdio', command: 'npx', args: ['github-mcp'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } }] };

/** pad-like with the planner step needing a tracker, and Jira and Linear in the Library. */
function withNeed(plugins: PluginDef[] = [JIRA, LINEAR], optional = false): WorkflowFile {
  const f = base();
  f.library.plugins = plugins;
  const step = must(f.workflows.flatMap((w) => w.steps).find((s) => s.kind === 'agent' && s.agent === 'planner'), 'f.workflows.flatMap((w) => w.steps).find((s) => s.kind === \'agent\' && s.agent...');
  if (step.kind === 'agent') step.needs = [optional ? { capability: 'tracker', optional: true } : 'tracker'];
  return f;
}
const at = (files: FileEntry[], path: string) => files.find((x) => x.path === path);
const front = (content: string) => parseYaml(must(must(/^---\n([\s\S]*?)\n---\n/.exec(content), '/^---\\n([\\s\\S]*?)\\n---\\n/.exec(content)')[1], '/^---\\n([\\s\\S]*?)\\n---\\n/.exec(content)[1]')) as Record<string, unknown>;

describe('needs', () => {
  it('a file with no needs keeps its hash and its harness', () => {
    expect(sourceHash(base())).toBe(sourceHash(JSON.parse(JSON.stringify(base())) as WorkflowFile));
    expect(needsIn(base())).toEqual([]);
  });

  it('validates clean when a Library plugin provides the need', () => {
    expect(validate(withNeed())).toEqual([]);
  });

  it('is a repo setting: config.env line, manifest param with its choices, no server in .mcp.json', () => {
    const r = compile(withNeed(), opts);
    expect(r.diagnostics).toEqual([]);
    const files = must(r.tree, 'r.tree').files;
    const env = must(at(files, 'payload/config.env'), 'at(files, \'payload/config.env\')').content;
    expect(env).toContain('# Which plugin this repository uses as its tracker: jira or linear.');
    expect(envValue(env, 'use_tracker')).toBe('');
    const m = JSON.parse(must(at(files, 'manifest.json'), 'at(files, \'manifest.json\')').content) as Manifest;
    const p = must(m.params.find((x) => x.name === 'use_tracker'), 'm.params.find((x) => x.name === \'use_tracker\')');
    expect(p).toMatchObject({ need: 'tracker', choices: ['jira', 'linear'] });
    expect(p.optional).toBeUndefined();
    expect(must(p.workflows, 'p.workflows').length).toBeGreaterThan(0);
    // the engine gives the server per step; the repo carries none of them
    expect(at(files, 'payload/mcp.json')).toBeUndefined();
  });

  it("allows the need's tools on an agent with a tool list, never a vendor's", () => {
    const f = withNeed();
    must(f.library.agents.find((a) => a.name === 'planner'), 'f.library.agents.find((a) => a.name === \'planner\')').tools = ['Read', 'Write'];
    const r = compile(f, opts);
    const tools = String(front(must(at(must(r.tree, 'r.tree').files, 'payload/claude/agents/planner.md'), 'at(r.tree.files, \'payload/claude/agents/planner.md\')').content)['tools']);
    expect(tools).toContain('mcp__tracker__*');
    expect(tools).not.toContain('mcp__atlassian__*');
    expect(tools).not.toContain('mcp__linear__*');
  });

  it('names each server of a pick after the need, so a plugin with two servers gets tracker and tracker-2', () => {
    const TWO: PluginDef = { name: 'two', description: 'Two servers', provides: ['tracker'], servers: [{ name: 'a', transport: 'http', url: 'https://a' }, { name: 'b', transport: 'http', url: 'https://b' }] };
    const f = withNeed([JIRA, TWO]);
    must(f.library.agents.find((a) => a.name === 'planner'), 'f.library.agents.find((a) => a.name === \'planner\')').tools = ['Read', 'Write'];
    const tools = String(front(must(at(must(compile(f, opts).tree, 'compile(f, opts).tree').files, 'payload/claude/agents/planner.md'), 'at(compile(f, opts).tree.files, \'payload/claude/agents/planner.md\')').content)['tools']);
    expect(tools).toContain('mcp__tracker__*');
    expect(tools).toContain('mcp__tracker-2__*');
    const step = must(f.workflows.flatMap((w) => w.steps).find((s) => s.kind === 'agent' && s.agent === 'planner'), 'f.workflows.flatMap((w) => w.steps).find((s) => s.kind === \'agent\' && s.agent...');
    expect(stepTools(f, step, () => 'two').servers.map((x) => x.as)).toEqual(['tracker', 'tracker-2']);
  });

  it('a single choice is the default; an optional need is not asked for', () => {
    const one = compile(withNeed([JIRA]), opts);
    expect(envValue(must(at(must(one.tree, 'one.tree').files, 'payload/config.env'), 'at(one.tree.files, \'payload/config.env\')').content, 'use_tracker')).toBe('jira');
    const opt = compile(withNeed([JIRA, LINEAR], true), opts);
    expect(must((JSON.parse(must(at(must(opt.tree, 'opt.tree').files, 'manifest.json'), 'at(opt.tree.files, \'manifest.json\')').content) as Manifest).params.find((x) => x.name === 'use_tracker'), '(JSON.parse(at(opt.tree.files, \'manifest.json\').content) as Manifest).params....').optional).toBe(true);
  });

  it('the run plan carries the needs of an agent step', () => {
    const r = runPlan(withNeed());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const steps = Object.values(r.plan.workflows).flatMap((w) => Object.values(w.steps));
    expect(steps.filter((s) => s.kind === 'agent' && s.needs).map((s) => s.kind === 'agent' && s.needs)).toEqual([[{ capability: 'tracker', optional: false }]]);
  });

  it("gives a step the servers of the repo's pick, and says what is missing or wrong", () => {
    const f = withNeed();
    const step = must(f.workflows.flatMap((w) => w.steps).find((s) => s.kind === 'agent' && s.agent === 'planner'), 'f.workflows.flatMap((w) => w.steps).find((s) => s.kind === \'agent\' && s.agent...');
    const picked = (v: string | undefined) => stepTools(f, step, (k) => (k === needKey('tracker') ? v : undefined));
    expect(picked('linear').servers.map((x) => [x.server.name, x.as])).toEqual([['linear', 'tracker']]);
    expect(picked('jira').servers.map((x) => [x.server.name, x.as])).toEqual([['atlassian', 'tracker']]);
    expect(picked('').missing).toEqual([{ capability: 'tracker', optional: false }]);
    expect(picked('trello').wrong).toEqual([{ need: 'tracker', value: 'trello', choices: ['jira', 'linear'] }]);
    const other = must(must(base().workflows[0], 'base().workflows[0]').steps.find((s) => s.kind === 'agent' && s.agent !== 'planner'), 'base().workflows[0].steps.find((s) => s.kind === \'agent\' && s.agent !== \'plan...');
    expect(stepTools(f, other, () => 'jira').servers).toEqual([]);
  });

  it("binds a run's needs to the repo's picks: the picked plugin's servers, nothing for an optional need left open, and says what is missing or wrong", () => {
    const pick = (f: WorkflowFile, v: string | undefined) => runBindings(f, (k) => (k === needKey('tracker') ? v : undefined));
    expect(pick(withNeed(), 'jira')).toEqual({ bindings: [{ capability: 'tracker', servers: ['atlassian'], plugin: 'jira' }], missing: [], wrong: [] });
    expect(pick(withNeed(), ' linear ').bindings).toEqual([{ capability: 'tracker', servers: ['linear'], plugin: 'linear' }]);
    expect(pick(withNeed(), '').missing.map((x) => x.key)).toEqual(['use_tracker']);
    expect(pick(withNeed([JIRA, LINEAR], true), undefined)).toEqual({ bindings: [], missing: [], wrong: [] });
    expect(pick(withNeed(), 'trello').wrong).toEqual([{ need: 'tracker', key: 'use_tracker', value: 'trello', choices: ['jira', 'linear'] }]);
    expect(pick(base(), 'jira')).toEqual({ bindings: [], missing: [], wrong: [] });
  });

  it('dress writes the pick from --use, keeps it on a re-dress, and changes it when asked again', () => {
    const tree = must(compile(withNeed(), opts).tree, 'compile(withNeed(), opts).tree');
    const first = planDress(tree, repo(), { set: { use_tracker: 'jira' } });
    expect(first.needs).toEqual([{ need: 'tracker', key: 'use_tracker', choices: ['jira', 'linear'], value: 'jira' }]);
    const t1 = apply(repo(), first, tree);
    expect(envValue(must(t1.files['.flowbench/config.env'], 't1.files[\'.flowbench/config.env\']'), 'use_tracker')).toBe('jira');
    const again = planDress(tree, t1);
    expect(must(must(again.needs, 'again.needs')[0], 'again.needs[0]').value).toBe('jira');
    expect(must(again.steps.find((s) => s.path === '.flowbench/config.env'), 'again.steps.find((s) => s.path === \'.flowbench/config.env\')').action).toBe('keep');
    const moved = planDress(tree, t1, { set: { use_tracker: 'linear' } });
    const cfg = must(moved.steps.find((s) => s.path === '.flowbench/config.env'), 'moved.steps.find((s) => s.path === \'.flowbench/config.env\')');
    expect(cfg.action).toBe('merge');
    expect(envValue(must(cfg.content, 'cfg.content'), 'use_tracker')).toBe('linear');
    expect(must(must(moved.needs, 'moved.needs')[0], 'moved.needs[0]').value).toBe('linear');
  });

  it('dress with no pick leaves it open and says so', () => {
    const tree = must(compile(withNeed(), opts).tree, 'compile(withNeed(), opts).tree');
    expect(planDress(tree, repo()).needs).toEqual([{ need: 'tracker', key: 'use_tracker', choices: ['jira', 'linear'], value: '' }]);
    expect(planDress(must(compile(base(), opts).tree, 'compile(base(), opts).tree'), repo()).needs).toBeUndefined();
  });

  it('hints the plugin the repo already points at, only when one matches', () => {
    const choices = [JIRA, LINEAR, GITHUB];
    expect(needHint(choices, { mcpJson: JSON.stringify({ mcpServers: { work: { type: 'http', url: 'https://mcp.linear.app/mcp' } } }) })).toBe('linear');
    expect(needHint(choices, { mcpJson: JSON.stringify({ mcpServers: { gh: { command: 'npx', args: ['github-mcp'] } } }) })).toBe('github-issues');
    expect(needHint(choices, { remotes: ['git@github.com:acme/app.git'] })).toBe('github-issues');
    expect(needHint(choices, { remotes: ['https://gitlab.com/acme/app.git'] })).toBeUndefined();
    expect(needHint(choices, { mcpJson: 'not json' })).toBeUndefined();
    expect(needHint([JIRA, { ...JIRA, name: 'jira-2' }], { mcpJson: JSON.stringify({ mcpServers: { atlassian: { url: 'https://mcp.atlassian.com/v2/mcp' } } }) })).toBeUndefined();
  });
});
