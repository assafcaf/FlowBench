import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { FileEntry, Manifest, PluginDef, WorkflowFile } from '@flowbench/schema';
import { compile, needHint, needKey, needsIn, planDress, runPlan, sourceHash, stepTools, validate } from '../src/index.js';
import { envValue } from '../src/dress/text.js';
import { COMPILER_VERSION, KIT_STUB } from './kit-stub.js';
import { apply, repo } from './dress/helpers.js';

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
  const step = f.workflows.flatMap((w) => w.steps).find((s) => s.kind === 'agent' && s.agent === 'planner')!;
  if (step.kind === 'agent') step.needs = [optional ? { capability: 'tracker', optional: true } : 'tracker'];
  return f;
}
const at = (files: FileEntry[], path: string) => files.find((x) => x.path === path);
const front = (content: string) => parseYaml(/^---\n([\s\S]*?)\n---\n/.exec(content)![1]!) as Record<string, unknown>;

describe('needs', () => {
  it('a file with no needs keeps its hash and its harness', () => {
    expect(sourceHash(base())).toBe(sourceHash(JSON.parse(JSON.stringify(base()))));
    expect(needsIn(base())).toEqual([]);
  });

  it('validates clean when a Library plugin provides the need', () => {
    expect(validate(withNeed())).toEqual([]);
  });

  it('is a repo setting: config.env line, manifest param with its choices, no server in .mcp.json', () => {
    const r = compile(withNeed(), opts);
    expect(r.diagnostics).toEqual([]);
    const files = r.tree!.files;
    const env = at(files, 'payload/config.env')!.content;
    expect(env).toContain('# Which plugin this repository uses as its tracker: jira or linear.');
    expect(envValue(env, 'use_tracker')).toBe('');
    const m = JSON.parse(at(files, 'manifest.json')!.content) as Manifest;
    const p = m.params.find((x) => x.name === 'use_tracker')!;
    expect(p).toMatchObject({ need: 'tracker', choices: ['jira', 'linear'] });
    expect(p.optional).toBeUndefined();
    expect(p.workflows!.length).toBeGreaterThan(0);
    // the engine gives the server per step; the repo carries none of them
    expect(at(files, 'payload/mcp.json')).toBeUndefined();
  });

  it("allows the need's tools on an agent with a tool list, never a vendor's", () => {
    const f = withNeed();
    f.library.agents.find((a) => a.name === 'planner')!.tools = ['Read', 'Write'];
    const r = compile(f, opts);
    const tools = String(front(at(r.tree!.files, 'payload/claude/agents/planner.md')!.content).tools);
    expect(tools).toContain('mcp__tracker__*');
    expect(tools).not.toContain('mcp__atlassian__*');
    expect(tools).not.toContain('mcp__linear__*');
  });

  it('names each server of a pick after the need, so a plugin with two servers gets tracker and tracker-2', () => {
    const TWO: PluginDef = { name: 'two', description: 'Two servers', provides: ['tracker'], servers: [{ name: 'a', transport: 'http', url: 'https://a' }, { name: 'b', transport: 'http', url: 'https://b' }] };
    const f = withNeed([JIRA, TWO]);
    f.library.agents.find((a) => a.name === 'planner')!.tools = ['Read'];
    const tools = String(front(at(compile(f, opts).tree!.files, 'payload/claude/agents/planner.md')!.content).tools);
    expect(tools).toContain('mcp__tracker__*');
    expect(tools).toContain('mcp__tracker-2__*');
    const step = f.workflows.flatMap((w) => w.steps).find((s) => s.kind === 'agent' && s.agent === 'planner')!;
    expect(stepTools(f, step, () => 'two').servers.map((x) => x.as)).toEqual(['tracker', 'tracker-2']);
  });

  it('a single choice is the default; an optional need is not asked for', () => {
    const one = compile(withNeed([JIRA]), opts);
    expect(envValue(at(one.tree!.files, 'payload/config.env')!.content, 'use_tracker')).toBe('jira');
    const opt = compile(withNeed([JIRA, LINEAR], true), opts);
    expect((JSON.parse(at(opt.tree!.files, 'manifest.json')!.content) as Manifest).params.find((x) => x.name === 'use_tracker')!.optional).toBe(true);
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
    const step = f.workflows.flatMap((w) => w.steps).find((s) => s.kind === 'agent' && s.agent === 'planner')!;
    const picked = (v: string | undefined) => stepTools(f, step, (k) => (k === needKey('tracker') ? v : undefined));
    expect(picked('linear').servers.map((x) => [x.server.name, x.as])).toEqual([['linear', 'tracker']]);
    expect(picked('jira').servers.map((x) => [x.server.name, x.as])).toEqual([['atlassian', 'tracker']]);
    expect(picked('').missing).toEqual([{ capability: 'tracker', optional: false }]);
    expect(picked('trello').wrong).toEqual([{ need: 'tracker', value: 'trello', choices: ['jira', 'linear'] }]);
    const other = base().workflows[0]!.steps.find((s) => s.kind === 'agent' && s.agent !== 'planner')!;
    expect(stepTools(f, other, () => 'jira').servers).toEqual([]);
  });

  it('dress writes the pick from --use, keeps it on a re-dress, and changes it when asked again', () => {
    const tree = compile(withNeed(), opts).tree!;
    const first = planDress(tree, repo(), { set: { use_tracker: 'jira' } });
    expect(first.needs).toEqual([{ need: 'tracker', key: 'use_tracker', choices: ['jira', 'linear'], value: 'jira' }]);
    const t1 = apply(repo(), first, tree);
    expect(envValue(t1.files['.flowbench/config.env']!, 'use_tracker')).toBe('jira');
    const again = planDress(tree, t1);
    expect(again.needs![0]!.value).toBe('jira');
    expect(again.steps.find((s) => s.path === '.flowbench/config.env')!.action).toBe('keep');
    const moved = planDress(tree, t1, { set: { use_tracker: 'linear' } });
    const cfg = moved.steps.find((s) => s.path === '.flowbench/config.env')!;
    expect(cfg.action).toBe('merge');
    expect(envValue(cfg.content!, 'use_tracker')).toBe('linear');
    expect(moved.needs![0]!.value).toBe('linear');
  });

  it('dress with no pick leaves it open and says so', () => {
    const tree = compile(withNeed(), opts).tree!;
    expect(planDress(tree, repo()).needs).toEqual([{ need: 'tracker', key: 'use_tracker', choices: ['jira', 'linear'], value: '' }]);
    expect(planDress(compile(base(), opts).tree!, repo()).needs).toBeUndefined();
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
