import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { FileEntry, PluginDef, WorkflowFile } from '@flowbench/schema';
import { compile, pluginAuth, pluginEnv, runPlan, sourceHash, validate } from '../../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { must } from '../../src/fault.js';

const FIXTURES = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));
const base = (): WorkflowFile => JSON.parse(readFileSync(FIXTURES + 'pad-like/workflow.json', 'utf8')) as WorkflowFile;
const opts = { kit: KIT_STUB, compilerVersion: COMPILER_VERSION };

const JIRA: PluginDef = {
  name: 'jira',
  description: 'Jira and Confluence: read, create and move issues',
  docs: 'https://support.atlassian.com/atlassian-rovo-mcp-server/',
  servers: [{ name: 'atlassian', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp' }],
};

/** pad-like with the planner using `plugin`. */
function withPlugin(plugin: PluginDef = JIRA): WorkflowFile {
  const f = base();
  f.library.plugins = [plugin];
  must(f.library.agents.find((a) => a.name === 'planner'), 'f.library.agents.find((a) => a.name === \'planner\')').plugins = [plugin.name];
  return f;
}
const at = (files: FileEntry[], path: string) => files.find((x) => x.path === path);
const front = (content: string) => parseYaml(must(must(/^---\n([\s\S]*?)\n---\n/.exec(content), '/^---\\n([\\s\\S]*?)\\n---\\n/.exec(content)')[1], '/^---\\n([\\s\\S]*?)\\n---\\n/.exec(content)[1]')) as Record<string, unknown>;
const rules = (f: unknown) => validate(f).map((d) => d.rule);

describe('plugins', () => {
  it('a file without plugins compiles as before (no .mcp.json, same hash input)', () => {
    const f = base();
    const r = compile(f, opts);
    expect(r.ok).toBe(true);
    expect(at(must(r.tree, 'r.tree').files, 'payload/mcp.json')).toBeUndefined();
    expect(sourceHash(f)).toBe(sourceHash(base()));
  });

  it('emits the server to .mcp.json, approves it, and gives it to the agent that lists it', () => {
    const r = compile(withPlugin(), opts);
    expect(r.diagnostics).toEqual([]);
    const files = must(r.tree, 'r.tree').files;
    const mcp: unknown = JSON.parse(must(at(files, 'payload/mcp.json'), 'at(files, \'payload/mcp.json\')').content);
    expect(mcp).toEqual({ mcpServers: { atlassian: { type: 'http', url: 'https://mcp.atlassian.com/v2/mcp' } } });
    expect(must(at(files, 'payload/mcp.json'), 'at(files, \'payload/mcp.json\')').target).toBe('.mcp.json');
    expect((JSON.parse(must(at(files, 'payload/settings.json'), 'at(files, \'payload/settings.json\')').content) as { enabledMcpjsonServers?: unknown }).enabledMcpjsonServers).toEqual(['atlassian']);
    const planner = front(must(at(files, 'payload/claude/agents/planner.md'), 'at(files, \'payload/claude/agents/planner.md\')').content);
    expect(planner['mcpServers']).toEqual(['atlassian']);
    expect(String(planner['tools'])).toContain('mcp__atlassian__*');
    const owner = front(must(at(files, 'payload/claude/agents/owner.md'), 'at(files, \'payload/claude/agents/owner.md\')').content);
    expect(owner['mcpServers']).toBeUndefined();
    expect(String(owner['tools'])).not.toContain('mcp__');
    expect(must(at(files, 'README.md'), 'at(files, \'README.md\')').content).toContain('sign in once with `/mcp`');
  });

  it('a plugin no used agent lists is not emitted', () => {
    const f = base();
    f.library.plugins = [JIRA];
    const r = compile(f, opts);
    expect(r.ok).toBe(true);
    expect(at(must(r.tree, 'r.tree').files, 'payload/mcp.json')).toBeUndefined();
  });

  it('a local server keeps its env as ${NAME} references', () => {
    const p: PluginDef = {
      name: 'jira-local',
      description: 'Jira through mcp-atlassian',
      servers: [{ name: 'jira', transport: 'stdio', command: 'uvx', args: ['mcp-atlassian'], env: { JIRA_URL: '${JIRA_URL}', JIRA_USERNAME: '${JIRA_USERNAME}', JIRA_API_TOKEN: '${JIRA_API_TOKEN}' } }],
    };
    const r = compile(withPlugin(p), opts);
    expect(r.diagnostics).toEqual([]);
    expect((JSON.parse(must(at(must(r.tree, 'r.tree').files, 'payload/mcp.json'), 'at(r.tree.files, \'payload/mcp.json\')').content) as { mcpServers: Record<string, unknown> }).mcpServers['jira']).toEqual({ type: 'stdio', command: 'uvx', args: ['mcp-atlassian'], env: must(p.servers[0], 'p.servers[0]').env });
    expect(pluginEnv(p)).toEqual(['JIRA_URL', 'JIRA_USERNAME', 'JIRA_API_TOKEN']);
    expect(pluginAuth(p)).toBe('env');
    expect(pluginAuth(JIRA)).toBe('oauth');
  });

  it('F23 refuses a credential written into the plugin', () => {
    const token = (headers: Record<string, string>) => withPlugin({ ...JIRA, servers: [{ name: 'gh', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers }] });
    expect(rules(token({ Authorization: 'Bearer ${GITHUB_TOKEN}' }))).not.toContain('F23');
    expect(rules(token({ Authorization: 'Bearer abc123def456' }))).toContain('F23');
    expect(rules(token({ 'X-Trace': 'ghp_0123456789abcdefghijABCDEFGHIJ' }))).toContain('F23');
    expect(rules(token({ Authorization: 'Bearer ${GITHUB_TOKEN:-abc123}' }))).toContain('F23');
    const env = withPlugin({ name: 'x', description: '', servers: [{ name: 'x', transport: 'stdio', command: 'npx', env: { API_KEY: 'hunter2', REGION: 'eu' } }] });
    const ds = validate(env).filter((d) => d.rule === 'F23');
    expect(ds).toHaveLength(1);
    expect(must(ds[0], 'ds[0]').message).toContain('${API_KEY}');
    const url = withPlugin({ ...JIRA, servers: [{ name: 'x', transport: 'http', url: 'https://me:pw@mcp.example.com/mcp' }] });
    expect(rules(url)).toContain('F23');
  });

  it('F22, F1, F2, and T9 by what a harness takes (ADR-0047)', () => {
    expect(rules(withPlugin({ ...JIRA, servers: [{ name: 'a', transport: 'http' }] }))).toContain('F22');
    expect(rules(withPlugin({ ...JIRA, servers: [{ name: 'a', transport: 'stdio', url: 'https://x' }] }))).toContain('F22');
    expect(rules(withPlugin({ ...JIRA, servers: [] }))).toContain('F22');
    const missing = base();
    must(missing.library.agents[0], 'missing.library.agents[0]').plugins = ['nope'];
    expect(rules(missing)).toContain('F1');
    const dup = withPlugin();
    must(dup.library.plugins, 'dup.library.plugins').push({ ...JIRA, name: 'jira-2' });
    expect(rules(dup)).toContain('F2');
    const codex = withPlugin();
    codex.harness.targets = [{ id: 'claude' }, { id: 'codex' }];
    // Codex takes tool servers: its agent's plugins reach it like Claude Code's
    expect(validate(codex).filter((d) => d.rule === 'T8' || d.rule === 'T9')).toEqual([]);
    const pi = withPlugin();
    const agent = must(pi.library.agents.find((a) => a.plugins?.length), 'an agent with plugins');
    agent.harness = 'pi';
    expect(validate(pi).filter((d) => d.rule === 'T9').map((d) => d.level)).toEqual(['error']);
    // a capability, not a name: a machine whose Pi agent takes servers clears it, and one whose Codex agent takes none raises it
    const at = '2026-12-06T10:00:00.000Z';
    const h = (harness: string, toolServers: 'none' | 'stdio' | 'http') => ({ harness, command: 'x', found: true, started: true, toolServers, authMethods: [], signIn: 'signed-in' as const, signInBy: 'agent' as const, from: 'environment' as const, checkedAt: at });
    const on = (hs: ReturnType<typeof h>[]) => ({ machine: { readiness: { harnesses: hs, secrets: [], programs: [], servers: [], checkedAt: at } } });
    expect(validate(pi, on([h('claude', 'http'), h('pi', 'stdio')])).filter((d) => d.rule === 'T9')).toEqual([]);
    agent.harness = 'codex';
    expect(validate(pi, on([h('claude', 'http'), h('codex', 'none')])).filter((d) => d.rule === 'T9')).toHaveLength(1);
  });
  it('engine runs (ADR-0047): the plan pins the definitions, steps name them, and no .mcp.json is written', () => {
    const r = compile(withPlugin(), { ...opts, servers: 'engine' });
    expect(r.diagnostics).toEqual([]);
    const files = must(r.tree, 'r.tree').files;
    expect(at(files, 'payload/mcp.json')).toBeUndefined();
    expect((JSON.parse(must(at(files, 'payload/settings.json'), 'settings').content) as { enabledMcpjsonServers?: unknown }).enabledMcpjsonServers).toBeUndefined();
    const p = runPlan(withPlugin());
    if (!p.ok) throw new Error(JSON.stringify(p.diagnostics));
    expect(p.plan.servers).toEqual({ atlassian: { transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', headers: {} } });
    const steps = Object.values(p.plan.workflows).flatMap((w) => Object.values(w.steps)).filter((s) => s.kind === 'agent');
    const named = steps.filter((s) => s.servers !== undefined);
    expect(named.length).toBeGreaterThan(0);
    for (const s of named) expect(s.servers).toEqual(['atlassian']);
    const plain = runPlan(base());
    expect(plain.ok && plain.plan.servers).toBeUndefined();
    // the definitions are part of the version's hash: a changed server definition is another version
    expect(sourceHash(withPlugin({ ...JIRA, servers: [{ name: 'atlassian', transport: 'http', url: 'https://other.example/mcp' }] }))).not.toBe(sourceHash(withPlugin()));
  });
});
