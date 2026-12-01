/** Harness-level files: settings fragment, CLAUDE.md block, gitignore and gitattributes lines, config.env,
 *  manifest, README, VERSION, harness.json, harness.lock.json, origins.json. */
import type { FileEntry, Manifest, ManifestConnection, PermissionSet, WorkflowFile } from '@flowbench/schema';
import { MANIFEST_FORMAT } from '@flowbench/schema';
import { LineWriter, sortKeys, withoutLayout } from '../text/index.js';
import { Tagged, entryOf, tag, writeJson } from './files.js';
import { jobPath } from './jobs.js';
import { O, type Model } from './model.js';
import { BRANCH_ALLOW, FB, FB_ALLOW, HARNESS_DENY, MERGE_ALLOW } from './fbsh.js';
import { scriptFile } from './paths.js';
import { decap, endDot, oneLine } from '../text/prose.js';
import { pluginEnv } from '../validate/plugins.js';
import { commandOf, reportLineOf, rootTriggers, triggerWf } from './skills.js';

/* ──────────────── permissions ──────────────── */

export interface Perms {
  allow: Array<{ rule: string; o: ReturnType<typeof O.compiler> }>;
  ask: Array<{ rule: string; o: ReturnType<typeof O.compiler> }>;
  deny: Array<{ rule: string; o: ReturnType<typeof O.compiler> }>;
  worktree: boolean;
}

export function permissionsOf(m: Model): Perms {
  const p: Perms = { allow: [], ask: [], deny: [], worktree: false };
  const push = (list: Perms['allow'], rule: string, o: Perms['allow'][number]['o']) => {
    if (!list.some((x) => x.rule === rule)) list.push({ rule, o });
  };
  // Scripts run only through `fb.sh check|script <name>` (manifest names), so the fb.sh rule
  // covers them; no rule lets an agent run a script file, or anything else, directly.
  push(p.allow, FB_ALLOW, O.compiler('permissions'));
  for (const r of HARNESS_DENY) push(p.deny, r, O.compiler('permissions'));
  if (m.usedAgents.some((a) => a.workspace === 'worktree')) {
    push(p.allow, BRANCH_ALLOW, O.compiler('worktree'));
    push(p.allow, MERGE_ALLOW, O.compiler('worktree'));
  }
  for (const a of m.usedAgents) {
    const ps: PermissionSet = a.permissions ?? {};
    for (const r of ps.allow ?? []) push(p.allow, m.sub(r), O.ent('agent', a.name, 'permissions'));
    for (const r of ps.ask ?? []) push(p.ask, m.sub(r), O.ent('agent', a.name, 'permissions'));
    for (const r of ps.deny ?? []) push(p.deny, m.sub(r), O.ent('agent', a.name, 'permissions'));
    if (a.workspace === 'worktree') p.worktree = true;
  }
  return p;
}

export function emitSettings(m: Model, p: Perms): FileEntry {
  const list = (xs: Perms['allow']) => (xs.length ? xs.map((x) => tag(x.rule, x.o)) : undefined);
  const value = {
    permissions: { allow: list(p.allow), ask: list(p.ask), deny: list(p.deny) },
    worktree: p.worktree ? tag({ baseRef: 'head' }, O.compiler('worktree')) : undefined,
    // The harness's own servers are approved with it: no "use this .mcp.json server?" prompt.
    enabledMcpjsonServers: m.usedPlugins.length ? m.usedPlugins.flatMap((x) => x.servers.map((s) => tag(s.name, O.ent('plugin', x.name, 'servers')))) : undefined,
  };
  return entryOf('payload/settings.json', writeJson(new LineWriter(), value, O.compiler('settings')));
}

/* ──────────────── plugins ──────────────── */

/** `.mcp.json` (json-merge): the used plugins' MCP servers in Claude Code's shape. Credentials
 *  stay `${NAME}` references, expanded by Claude Code from the environment it runs in. */
export function emitMcp(m: Model): FileEntry | undefined {
  if (!m.usedPlugins.length) return undefined;
  const servers: Record<string, unknown> = {};
  for (const p of m.usedPlugins)
    for (const s of p.servers) {
      if (servers[s.name]) continue;
      const v =
        s.transport === 'stdio'
          ? { type: 'stdio', command: s.command, args: s.args?.length ? s.args : undefined, env: s.env && Object.keys(s.env).length ? s.env : undefined }
          : { type: s.transport, url: s.url, headers: s.headers && Object.keys(s.headers).length ? s.headers : undefined };
      servers[s.name] = tag(v, O.ent('plugin', p.name, 'servers'));
    }
  return entryOf('payload/mcp.json', writeJson(new LineWriter(), { mcpServers: servers }, O.compiler('mcp')));
}

/** One line per used plugin for CLAUDE.md and the README: how it signs in, never a secret. */
export function pluginLines(m: Model): Array<{ text: string; o: ReturnType<typeof O.compiler> }> {
  return m.usedPlugins.map((p) => {
    const env = pluginEnv(p);
    const names = p.servers.map((s) => `\`${s.name}\``).join(', ');
    const how = env.length
      ? `set ${env.map((e) => `\`${e}\``).join(', ')} in the environment Claude Code starts in (never in a file you commit)`
      : p.servers.some((s) => s.transport !== 'stdio')
        ? 'sign in once with `/mcp` in Claude Code'
        : 'nothing to set';
    const docs = p.docs ? ` Setup: ${p.docs}` : '';
    return { text: `- Plugin \`${p.name}\` (MCP ${p.servers.length > 1 ? 'servers' : 'server'} ${names}): ${how}.${docs}`, o: O.ent('plugin', p.name, 'servers') };
  });
}

/* ──────────────── CLAUDE.md block, snippet, gitignore, config ──────────────── */

function snippetLines(m: Model, w: LineWriter): void {
  const h = m.file.harness;
  w.add(`## FlowBench harness: ${h.name} ${h.version}`, O.harness('name'));
  w.blank(O.harness('description'));
  w.add(endDot(oneLine(m.sub(h.description))), O.harness('description'));
  w.blank(O.compiler('claude-md'));
  w.add('Commands:', O.compiler('claude-md'));
  for (const t of rootTriggers(m)) {
    const root = triggerWf(m, t);
    const hint = t.argumentHint ? ` ${t.argumentHint}` : '';
    w.add(`- \`/${commandOf(m, t)}${hint}\`: runs "${root.wf.name}". ${endDot(oneLine(m.sub(t.description ?? root.wf.description)))}`, O.step(root.wf.id, t.id, 'command'));
  }
  const c = O.compiler('claude-md');
  w.blank(c);
  w.add('A run keeps its state in `.work/runs/<id>/` (ignored by git); start the same command again to resume an unfinished run.', c);
  w.add(`Check the harness with \`${FB} preflight\` (it must print \`PREFLIGHT OK\`).`, c);
  w.add('`.claude/agents/`, `.claude/skills/` and `.flowbench/` entries of this harness are generated: change the FlowBench workflow and dress again rather than editing them.', c);
  if (m.targetParams.size) w.add('Per-repository values live in `.flowbench/config.env`; that file is yours.', c);
  const plugins = pluginLines(m);
  if (plugins.length) {
    w.blank(c);
    w.add('Plugins (MCP servers in `.mcp.json`; their agents call them as `mcp__<server>__<tool>`):', c);
    for (const x of plugins) w.add(x.text, x.o);
  }
}

export function emitClaudeMd(m: Model): FileEntry[] {
  const name = m.file.harness.name;
  const block = new LineWriter();
  block.add(`<!-- flowbench:begin ${name} -->`, O.compiler('marker'));
  snippetLines(m, block);
  block.add(`<!-- flowbench:end ${name} -->`, O.compiler('marker'));
  const snip = new LineWriter();
  snippetLines(m, snip);
  return [entryOf('payload/claude-md-block.md', block), entryOf('payload/flowbench/claude-md-snippet.md', snip)];
}

/** The AGENTS.md block, read by the exec targets (Codex, Pi): the same bytes for every set of them. */
export function emitAgentsMd(m: Model): FileEntry {
  const h = m.file.harness;
  const w = new LineWriter();
  const c = O.compiler('agents-md');
  w.add(`<!-- flowbench:begin ${h.name} -->`, O.compiler('marker'));
  w.add(`## FlowBench harness: ${h.name} ${h.version}`, O.harness('name'));
  w.blank(O.harness('description'));
  w.add(endDot(oneLine(m.sub(h.description))), O.harness('description'));
  w.blank(c);
  w.add('Commands (in Codex type `$<command> …`, in Pi `/<command> …`):', c);
  for (const t of rootTriggers(m)) {
    const root = triggerWf(m, t);
    const hint = t.argumentHint ? ` ${t.argumentHint}` : '';
    w.add(`- \`${commandOf(m, t)}${hint}\`: runs "${root.wf.name}". ${endDot(oneLine(m.sub(t.description ?? root.wf.description)))}`, O.step(root.wf.id, t.id, 'command'));
  }
  w.blank(c);
  w.add('A command starts the orchestrator in this session; each agent step runs headless through `fb.sh dispatch`, which prints its REPORT line. Gates ask you here, in the chat.', c);
  w.add('A run keeps its state in `.work/runs/<id>/` (ignored by git); start the same command again to resume an unfinished run.', c);
  w.add(`Check the harness with \`${FB} preflight\` (it must print \`PREFLIGHT OK\`).`, c);
  w.add('`.agents/skills/` and `.flowbench/` entries of this harness are generated: change the FlowBench workflow and dress again rather than editing them.', c);
  if (m.targetParams.size) w.add('Per-repository values live in `.flowbench/config.env`; that file is yours.', c);
  w.add(`<!-- flowbench:end ${h.name} -->`, O.compiler('marker'));
  return entryOf('payload/agents-md-block.md', w);
}

export function emitGitignore(): FileEntry {
  const w = new LineWriter();
  for (const l of ['.work/', '.claude/worktrees/', '*.flowbench-new']) w.add(l, O.compiler('gitignore'));
  return entryOf('payload/gitignore.lines', w);
}

/** `.gitattributes` lines forcing LF on every folder of managed files (the ones the dress lock
 *  hashes): with core.autocrlf=true a fresh clone or worktree would check them out with CRLF, so
 *  their sha256 (`fb.sh check|script|dispatch`) would differ and bash would choke on the scripts.
 *  `.flowbench/` as a whole; elsewhere the folder two levels deep (`.claude/agents/`), never a
 *  merged file of yours (settings.json, CLAUDE.md, AGENTS.md). Only lines a repo lacks are appended. */
export function emitGitattributes(files: FileEntry[]): FileEntry {
  const paths = new Set<string>();
  for (const f of files) {
    if (f.policy !== 'managed' || !f.target) continue;
    const parts = f.target.split('/');
    // a managed file right under a folder of yours (none today) is named alone
    paths.add(parts[0] === '.flowbench' ? '.flowbench/**' : parts.length < 3 ? f.target : parts.slice(0, 2).join('/') + '/**');
  }
  const w = new LineWriter();
  for (const p of [...paths].sort()) w.add(`${p} text eol=lf`, O.compiler('gitattributes'));
  return entryOf('payload/gitattributes.lines', w);
}

export function emitConfig(m: Model): FileEntry | undefined {
  if (!m.targetParams.size) return undefined;
  const w = new LineWriter();
  w.add(`# Per-repository values for the FlowBench harness "${m.file.harness.name}".`, O.harness('name'));
  w.add(`# This file is yours once written: dressing again never changes it. Read a value with: ${FB} config <name>`, O.compiler('config'));
  for (const p of m.targetParams.values()) {
    w.blank(O.ent('param', p.name));
    w.add(`# ${oneLine(p.description)}`, O.ent('param', p.name, 'description'));
    w.add(`${p.name}=${p.value ?? ''}`, O.ent('param', p.name, 'value'));
  }
  return entryOf('payload/config.env', w);
}

/* ──────────────── manifest ──────────────── */

export function buildManifest(m: Model, opts: { sourceHash: string; compilerVersion: string; kitVersion: string }, p: Perms): { manifest: Manifest; tagged: unknown } {
  const h = m.file.harness;
  const hOrigin = O.harness('version');
  const entries = rootTriggers(m).map((t) => {
    const wf = triggerWf(m, t).wf.id;
    return tag({ trigger: t.id, command: '/' + commandOf(m, t), skill: commandOf(m, t), workflow: wf }, O.step(wf, t.id, 'command'));
  });
  const workflows = m.wfs.map((info) => {
    const wf = info.wf.id;
    const steps = info.g.steps.map((s) => {
      const ports = info.ports.get(s.id)!;
      const io = (dir: 'in' | 'out') =>
        (dir === 'in' ? ports.inputs : ports.outputs).map((x) => {
          const refs = dir === 'in' ? m.inPaths(wf, s.id, x.name) : m.outPaths(wf, s.id, x.name);
          return { port: x.name, artifact: x.artifact, path: refs[0]?.path };
        });
      const sc = (s.kind === 'script' || s.kind === 'check') ? m.scripts.get(s.script) : undefined;
      return tag(
        {
          id: s.id,
          kind: s.kind,
          name: s.name,
          stage: info.st.stageOf.get(s.id) ?? 0,
          agent: s.kind === 'agent' ? m.agentName(s.agent) : s.kind === 'workflow' && m.dispatchIn(wf, s.id) ? `${m.ns}workflow-runner` : undefined,
          job: s.kind === 'agent' ? jobPath(wf, s.id) : undefined,
          script: sc ? scriptFile(sc) : undefined,
          workflow: s.kind === 'workflow' ? s.workflow : undefined,
          inputs: io('in'),
          outputs: io('out'),
          reportLine: reportLineOf(m, wf, s),
          depth: info.depth.get(s.id) ?? 0,
        },
        O.step(wf, s.id),
      );
    });
    const connections = info.wf.connections.map((c) => {
      const from = info.g.byId.get(c.from.step);
      let on: string | undefined;
      if (from?.kind === 'agent') on = 'DONE';
      else if (from?.kind === 'check') on = c.from.port === 'pass' ? 'PASS' : 'FAIL';
      else if (from?.kind === 'gate') on = c.from.port;
      else if (from?.kind === 'script') on = 'OK';
      else if (from?.kind === 'workflow') on = 'DONE';
      const art = from && c.from.port ? info.ports.get(from.id)?.outputs.find((x) => x.name === c.from.port)?.artifact : undefined;
      const mc: ManifestConnection = {
        id: c.id,
        kind: c.kind,
        from: c.from,
        to: c.to,
        ...(on !== undefined ? { on } : {}),
        ...(art !== undefined ? { artifact: art } : {}),
        ...(c.forEach !== undefined ? { forEach: c.forEach } : {}),
        ...(c.kind === 'dispatch' ? { fanOut: c.fanOut ?? 1, join: c.join ?? 'all' } : {}),
      };
      return tag(mc, O.conn(wf, c.id));
    });
    const loops = info.g.loops.map((c) =>
      tag(
        { connection: c.id, from: c.from.step, to: c.to.step, maxAttempts: c.maxAttempts ?? 1, counter: `loops/${wf}.${c.id}.count`, onExhausted: c.onExhausted ?? 'halt' },
        O.conn(wf, c.id, 'maxAttempts'),
      ),
    );
    const gates = info.g.steps.flatMap((s) =>
      s.kind !== 'gate'
        ? []
        : [
            tag(
              {
                step: s.id,
                question: oneLine(m.prose(s.question).text),
                approvers: s.approvers ?? [],
                decisions: (info.ports.get(s.id)?.outputs ?? []).map((d) => {
                  const c = info.wf.connections.find((x) => x.from.step === s.id && x.from.port === d.name);
                  return { decision: d.name, connection: c?.id ?? '', to: c?.to.step ?? '', advances: c?.kind !== 'loop' };
                }),
              },
              O.step(wf, s.id, 'decisions'),
            ),
          ],
    );
    const mw = { id: wf, name: info.wf.name, skill: info.skill, stages: info.st.stages, steps, connections, loops, gates };
    return tag(mw, O.wf(wf));
  });
  const agents = m.usedAgents.map((a) =>
    tag({ name: m.agentName(a.name), file: `.claude/agents/${m.agentName(a.name)}.md`, model: a.model ?? 'inherit', tools: m.toolsOf(a).tools }, O.ent('agent', a.name)),
  );
  if (m.runner) agents.push(tag({ name: `${m.ns}workflow-runner`, file: `.claude/agents/${m.ns}workflow-runner.md`, model: 'inherit', tools: undefined }, O.compiler('workflow-runner')));
  const artifacts = m.usedArtifacts.map((a) =>
    tag(
      {
        name: a.name,
        format: a.format,
        path: a.path ?? `.work/runs/{run}/${a.name}.${a.format === 'json' ? 'json' : 'md'}`,
        template: a.template !== undefined ? `.flowbench/artifacts/${a.name}.md` : undefined,
        items: a.items,
      },
      O.ent('artifact', a.name),
    ),
  );
  const scripts = m.usedScripts.map((s) => tag({ name: s.name, file: scriptFile(s), runtime: s.runtime }, O.ent('script', s.name)));
  const usedBy = m.paramWorkflows();
  const params = [...m.targetParams.values()].map((x) => tag({ name: x.name, default: x.value, workflows: usedBy.get(x.name) ?? [], ...(x.optional ? { optional: true as const } : {}) }, O.ent('param', x.name)));
  const perms = {
    allow: p.allow.map((x) => tag(x.rule, x.o)),
    ask: p.ask.map((x) => tag(x.rule, x.o)),
    deny: p.deny.map((x) => tag(x.rule, x.o)),
  };
  const tagged = {
    format: MANIFEST_FORMAT,
    harness: tag({ name: h.name, version: h.version, sourceHash: opts.sourceHash, compilerVersion: opts.compilerVersion, kitVersion: opts.kitVersion }, hOrigin),
    runDir: '.work/runs/{run}',
    entries,
    workflows,
    agents,
    artifacts,
    scripts,
    params,
    permissions: tag(perms, O.compiler('permissions')),
    // Only when there are some, so harnesses without plugins keep their bytes.
    plugins: m.usedPlugins.length
      ? m.usedPlugins.map((x) => tag({ name: x.name, servers: x.servers.map((s) => s.name), env: pluginEnv(x) }, O.ent('plugin', x.name)))
      : undefined,
  };
  const manifest = JSON.parse(JSON.stringify(untag(tagged))) as Manifest;
  return { manifest, tagged };
}

function untag(v: unknown): unknown {
  if (v instanceof Tagged) return untag(v.value);
  if (Array.isArray(v)) return v.map(untag);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, untag(x)]));
  return v;
}

export function emitManifest(tagged: unknown): FileEntry[] {
  const make = (path: string) => entryOf(path, writeJson(new LineWriter(), tagged, O.compiler('manifest')));
  return [make('manifest.json'), make('payload/flowbench/manifest.json')];
}

/* ──────────────── harness.json, VERSION, README ──────────────── */

/** The source file, canonical (keys sorted, layout dropped), each part tagged with its origin. */
export function emitHarnessJson(file: WorkflowFile): FileEntry {
  const src = sortKeys(withoutLayout(file)) as Record<string, unknown> & WorkflowFile;
  const lib = src.library;
  const tagged = {
    ...src,
    harness: tag(src.harness, O.harness('meta')),
    params: src.params?.map((p) => tag(p, O.ent('param', p.name))),
    library: {
      ...lib,
      agents: lib.agents.map((a) => tag(a, O.ent('agent', a.name))),
      skills: lib.skills.map((a) => tag(a, O.ent('skill', a.name))),
      rules: lib.rules.map((a) => tag(a, O.ent('rule', a.name))),
      artifacts: lib.artifacts.map((a) => tag(a, O.ent('artifact', a.name))),
      scripts: lib.scripts.map((a) => tag(a, O.ent('script', a.name))),
      plugins: lib.plugins?.map((a) => tag(a, O.ent('plugin', a.name))),
    },
    workflows: src.workflows.map((w) =>
      tag(
        {
          ...w,
          steps: w.steps.map((s) => tag(s, O.step(w.id, s.id))),
          connections: w.connections.map((c) => tag(c, O.conn(w.id, c.id))),
        },
        O.wf(w.id),
      ),
    ),
  };
  return entryOf('harness.json', writeJson(new LineWriter(), tagged, O.harness('source')));
}

/** The workflow in the dressed repo (`.flowbench/workflow.json`): canonical source, so the app's engine
 *  can walk any run there from the repo alone, whoever starts it (app, MCP, terminal). */
export const DRESSED_WORKFLOW = '.flowbench/workflow.json';

export function emitDressedWorkflow(file: WorkflowFile): FileEntry {
  return entryOf('payload/flowbench/workflow.json', writeJson(new LineWriter(), sortKeys(withoutLayout(file)), O.harness('source')));
}

export function emitVersions(m: Model): FileEntry[] {
  const v = () => new LineWriter().add(m.file.harness.version, O.harness('version'));
  return [entryOf('VERSION', v()), entryOf('payload/flowbench/VERSION', v())];
}

const TARGET_WORDS: Record<string, string> = {
  claude: 'Claude Code: `/<command>`; agents run as native subagents (`.claude/agents/`, `.claude/skills/`, `.claude/settings.json`, `CLAUDE.md`).',
  codex: 'Codex CLI: `$<command>`; each agent step runs headless through `fb.sh dispatch` and `.flowbench/targets/codex/launch.sh` (`codex exec`), with `.agents/skills/`, `.codex/rules/flowbench.rules` and `AGENTS.md`.',
  pi: 'Pi: `/<command>`; each agent step runs headless through `fb.sh dispatch` and `.flowbench/targets/pi/launch.sh` (`pi -p`), with `.agents/skills/`, `.pi/prompts/`, the `.pi/extensions/flowbench-guard.ts` extension and `AGENTS.md`.',
};

export function emitReadme(m: Model, p: Perms, targets: string[] = ['claude']): FileEntry {
  const h = m.file.harness;
  const w = new LineWriter();
  const c = O.compiler('readme');
  w.add(`# ${h.name} ${h.version}`, O.harness('name'));
  w.blank(c);
  w.add(endDot(oneLine(m.sub(h.description))), O.harness('description'));
  w.blank(c);
  w.add('A Claude Code harness compiled by FlowBench. `payload/` is what lands in a repository: `payload/claude/` becomes its `.claude/`. Do not edit the files here; change the workflow (`harness.json`) and compile again.', c);
  w.blank(c);
  w.add('## Install into a repository', c);
  w.blank(c);
  w.add('Needs Node 20 or later, bash and git. From this folder:', c);
  w.blank(c);
  w.add('```sh', c);
  w.add('./install.sh /path/to/repo             # show the plan: what it would write; changes nothing', c);
  w.add('./install.sh /path/to/repo --apply     # dress the repository', c);
  w.add('./uninstall.sh /path/to/repo           # show what taking it off would do', c);
  w.add('./uninstall.sh /path/to/repo --apply   # take it off again', c);
  w.add('```', c);
  w.blank(c);
  w.add(`Then commit the new files in that repository (a run refuses to start while harness files are uncommitted), start Claude Code there and check the harness with \`${FB} preflight\`.`, c);
  w.add('Each run works on its own branch `flowbench/<run id>`; nothing is pushed: the run ends by printing the commands to push it and open a pull request.', c);
  w.add('Files you edited are merged on upgrade, never silently overwritten.', c);
  if (targets.join() !== 'claude') {
    w.blank(c);
    w.add('## Targets', c);
    w.blank(c);
    for (const t of targets) w.add(`- ${TARGET_WORDS[t] ?? t}`, O.harness('targets'));
  }
  w.blank(c);
  w.add('## Commands', c);
  w.blank(c);
  for (const t of rootTriggers(m)) {
    const root = triggerWf(m, t);
    w.add(`- \`/${commandOf(m, t)}${t.argumentHint ? ' ' + t.argumentHint : ''}\`: runs "${root.wf.name}".`, O.step(root.wf.id, t.id, 'command'));
  }
  w.blank(c);
  w.add('## Workflows', c);
  w.blank(c);
  for (const info of m.wfs) {
    const steps = info.st.stages.flat().map((id) => info.g.byId.get(id)!.name);
    w.add(`- **${info.wf.name}** (\`${info.skill}\`): ${steps.join(' → ')}.`, O.wf(info.wf.id, 'steps'));
  }
  w.blank(c);
  w.add('## Agents', c);
  w.blank(c);
  for (const a of m.usedAgents) w.add(`- \`${m.agentName(a.name)}\` (${a.model ?? 'inherit'}): ${endDot(oneLine(m.sub(a.description)))}`, O.ent('agent', a.name, 'description'));
  if (m.runner) w.add(`- \`${m.ns}workflow-runner\`: runs one copy of a nested workflow (generated).`, O.compiler('workflow-runner'));
  if (m.targetParams.size) {
    w.blank(c);
    w.add('## Per-repository values', c);
    w.blank(c);
    w.add('Written once to `.flowbench/config.env`; set them on install with `--set name=value`, or edit that file.', c);
    w.blank(c);
    for (const x of m.targetParams.values())
      w.add(`- \`${x.name}\`${x.value !== undefined ? ` (default \`${x.value}\`)` : ''}: ${decap(endDot(oneLine(x.description)))}`, O.ent('param', x.name));
  }
  const plugins = pluginLines(m);
  if (plugins.length) {
    w.blank(c);
    w.add('## Plugins', c);
    w.blank(c);
    w.add('Their MCP servers are merged into `.mcp.json` (your own servers are kept). The harness holds no credentials:', c);
    w.blank(c);
    for (const x of plugins) w.add(x.text, x.o);
  }
  w.blank(c);
  w.add('## Permissions it adds', c);
  w.blank(c);
  w.add('Merged into `.claude/settings.json` (your own rules are kept):', c);
  w.blank(c);
  for (const [k, list] of [['allow', p.allow], ['ask', p.ask], ['deny', p.deny]] as const)
    for (const x of list) w.add(`- ${k} \`${x.rule}\``, x.o);
  return entryOf('README.md', w);
}

export function emitLock(m: Model, v: { sourceHash: string; treeHash: string; compilerVersion: string; kitVersion: string; targets?: string[] }): FileEntry {
  const h = m.file.harness;
  const value = {
    format: 'flowbench.harness-lock/v1',
    name: tag(h.name, O.harness('name')),
    version: tag(h.version, O.harness('version')),
    sourceHash: v.sourceHash,
    treeHash: v.treeHash,
    compilerVersion: v.compilerVersion,
    kitVersion: tag(v.kitVersion, O.compiler('kit')),
    // left out for the default (Claude alone), so a Claude harness keeps its bytes
    ...(v.targets && v.targets.join() !== 'claude' ? { targets: tag(v.targets, O.harness('targets')) } : {}),
  };
  return entryOf('harness.lock.json', writeJson(new LineWriter(), value, O.compiler('lock')));
}

/** `{path: LineOrigin[]}` for every generated file (kit files are all kit; left out). */
export function emitOrigins(files: FileEntry[]): FileEntry {
  const w = new LineWriter();
  const o = O.compiler('origins');
  const list = files.filter((f) => !f.sources.every((s) => s.kind === 'kit'));
  w.add('{', o);
  list.forEach((f, i) => w.add(`  ${JSON.stringify(f.path)}: ${JSON.stringify(f.lines)}${i < list.length - 1 ? ',' : ''}`, o));
  w.add('}', o);
  return entryOf('origins.json', w);
}
