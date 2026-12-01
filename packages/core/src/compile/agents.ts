/** Agent files: `payload/claude/agents/<ns><name>.md` (+ bundled files): the definition as written. */
import type { AgentDef, FileEntry, HookDef } from '@flowbench/schema';
import { LineWriter, yamlField } from '../text/index.js';
import { entryOf } from './files.js';
import { O, type Model } from './model.js';
import { paramLine } from './fbsh.js';
import { scriptFile } from './paths.js';
import { oneLine } from '../text/prose.js';

const ENTITY = (a: AgentDef, field: string) => O.ent('agent', a.name, field);

function hooksYaml(m: Model, hooks: HookDef[]): Record<string, unknown> {
  const out: Record<string, Array<Record<string, unknown>>> = {};
  for (const h of hooks) {
    const s = m.scripts.get(h.script);
    if (!s) continue;
    // The hook runs in the session's process cwd, which is not the worktree of an agent
    // working in one: take the cwd from the hook input JSON (no jq) and hand it to the
    // script as FLOWBENCH_CWD, running it there too (scripts use `git -C "$FLOWBENCH_CWD"`).
    const command =
      `cwd="$(tr -d '\\n' | grep -o '"cwd"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed 's/^"cwd"[[:space:]]*:[[:space:]]*"//; s/"$//')"; ` +
      `[ -d "$cwd" ] || cwd="$PWD"; export FLOWBENCH_CWD="$cwd"; cd "$cwd"; ${s.runtime} "$CLAUDE_PROJECT_DIR/${scriptFile(s)}" >&2 || exit 2`;
    (out[h.event] ??= []).push({ ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [{ type: 'command', command }] });
  }
  return out;
}

export function emitAgent(m: Model, a: AgentDef): FileEntry[] {
  const w = new LineWriter();
  const name = m.agentName(a.name);
  const { tools, added } = m.toolsOf(a);
  const fm = (key: string, value: unknown, field: string) => {
    if (value !== undefined) w.add(yamlField(key, value), field === '' ? O.compiler(key) : ENTITY(a, field));
  };
  w.add('---', O.compiler('frontmatter'));
  fm('name', name, 'name');
  fm('description', oneLine(m.sub(a.description)), 'description');
  if (tools) w.add(yamlField('tools', tools.join(', ')), added.length ? O.compiler('tools') : ENTITY(a, 'tools'));
  const dis = m.disallowedOf(a);
  if (dis) w.add(yamlField('disallowedTools', dis.join(', ')), a.disallowedTools?.length ? ENTITY(a, 'disallowedTools') : ENTITY(a, 'workspace'));
  fm('model', a.model ?? 'inherit', 'model');
  fm('effort', a.effort, 'effort');
  fm('maxTurns', a.limits?.maxTurns, 'limits');
  if (a.skills?.length) fm('skills', a.skills.map((s) => m.ns + s), 'skills');
  // Plugin servers by name: the session's connection from `.mcp.json` (one sign-in for all).
  const servers = m.serversOf(a).map((x) => x.server.name);
  if (servers.length) fm('mcpServers', servers, 'plugins');
  if (a.memory && a.memory !== 'none') fm('memory', a.memory, 'memory');
  if (a.workspace === 'worktree') fm('isolation', 'worktree', 'workspace');
  if (a.hooks?.length) fm('hooks', hooksYaml(m, a.hooks), 'hooks');
  w.add('---', O.compiler('frontmatter'));
  roleBody(m, a, w);
  return [entryOf(`payload/claude/agents/${name}.md`, w)];
}

/** An agent's bundled files, shared by every target: `.flowbench/files/<agent>/…`. */
export function emitAgentFiles(a: AgentDef): FileEntry[] {
  return (a.files ?? []).map((f) => entryOf(`payload/flowbench/files/${a.name}/${f.path}`, new LineWriter().add(f.content, ENTITY(a, 'files')), f.executable ?? false));
}

/**
 * The neutral role of an agent for exec targets (Codex, Pi): `.flowbench/agents/<name>.md`,
 * no frontmatter: the definition as written, which the engine gives that harness's session.
 */
export function emitRole(m: Model, a: AgentDef): FileEntry {
  const w = new LineWriter();
  roleBody(m, a, w);
  return entryOf(`payload/flowbench/agents/${m.agentName(a.name)}.md`, w);
}

function roleBody(m: Model, a: AgentDef, w: LineWriter): void {
  const sys = m.prose(a.system);
  w.add(sys.text.trim(), ENTITY(a, 'system'));
  for (const p of sys.params) {
    w.blank(O.ent('param', p.name));
    w.add(paramLine(p), O.ent('param', p.name));
  }

  const rules = m.rulesForAgent(a.name);
  if (rules.length) {
    w.blank(O.compiler('rules'));
    w.add('## Rules', O.compiler('rules'));
    w.blank(O.compiler('rules'));
    for (const r of rules) {
      w.add(`- ${oneLine(m.prose(r.text).text)} (rule ${r.name})`, O.ent('rule', r.name, 'text'));
    }
  }

  if (a.files?.length) {
    w.blank(ENTITY(a, 'files'));
    w.add('## Your files', ENTITY(a, 'files'));
    w.blank(ENTITY(a, 'files'));
    w.add(`Reference files for you are in \`.flowbench/files/${a.name}/\`:`, ENTITY(a, 'files'));
    for (const f of a.files) w.add(`- \`.flowbench/files/${a.name}/${f.path}\``, ENTITY(a, 'files'));
  }
  // nothing of the platform's: the agent is its definition and nothing else (docs/engine.md)
}
