/** The harness's prose for people: README.md. Nothing goes into CLAUDE.md or AGENTS.md: an agent
 *  reads the repo's own as the person wrote it. */
import type { FileEntry } from '@flowbench/schema';
import { LineWriter } from '../text/index.js';
import { decap, endDot, oneLine } from '../text/prose.js';
import { pluginEnv } from '../validate/plugins.js';
import { commandOf, rootTriggers, triggerWf } from './entry.js';
import { FB } from './fbsh.js';
import { entryOf } from './files.js';
import { O, type Model } from './model.js';
import type { Perms } from './perms.js';
import { must } from '../fault.js';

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

/* ──────────────── README ──────────────── */

/** `targets`: the selected targets, each with the line its adapter gives the README. */
export function emitReadme(m: Model, p: Perms, targets: Array<{ id: string; readme?: string }> = [{ id: 'claude' }], servers: 'harness' | 'engine' = 'harness', way = false): FileEntry {
  const h = m.file.harness;
  const w = new LineWriter();
  const c = O.compiler('readme');
  w.add(`# ${h.name} ${h.version}`, O.harness('name'));
  w.blank(c);
  w.add(endDot(oneLine(m.sub(h.description))), O.harness('description'));
  w.blank(c);
  w.add('A harness compiled by FlowBench: the workflow, its agents, skills, rules and scripts. `payload/` is what lands in a repository: `payload/claude/` becomes its `.claude/`. Do not edit the files here; change the workflow (`harness.json`) and compile again.', c);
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
  w.add(`Then commit the new files in that repository (a run refuses to start while harness files are uncommitted) and check the harness with \`${FB} preflight\`.`, c);
  w.add('A run is started from FlowBench (Run in the app, or `flowbench run <repo> <command>` in a terminal), whose engine walks it step by step: each agent step is its own session, told only what the workflow says.', c);
  w.add('Each run works on its own branch `flowbench/<run id>`; nothing is pushed: the run ends by printing the commands to push it and open a pull request.', c);
  w.add('Files you edited are merged on upgrade, never silently overwritten.', c);
  if (targets.map((t) => t.id).join() !== 'claude') {
    w.blank(c);
    w.add('## Targets', c);
    w.blank(c);
    for (const t of targets) w.add(`- ${t.readme ?? t.id}`, O.harness('targets'));
  }
  w.blank(c);
  w.add('## Commands', c);
  w.blank(c);
  for (const t of rootTriggers(m)) {
    const root = triggerWf(m, t);
    w.add(`- \`${commandOf(m, t)}${t.argumentHint ? ' ' + t.argumentHint : ''}\`: runs "${root.wf.name}".`, O.step(root.wf.id, t.id, 'command'));
  }
  if (way) {
    w.blank(c);
    w.add(`To work through it without FlowBench, load the skill \`/${m.ns}way-of-working\`: a suggested way of working, its steps in order and where the work goes next. It is a suggestion; FlowBench's engine walks the same steps when it runs the workflow.`, O.compiler('way-of-working'));
  }
  w.blank(c);
  w.add('## Workflows', c);
  w.blank(c);
  for (const info of m.wfs) {
    const steps = info.st.stages.flat().map((id) => must(info.g.byId.get(id), 'info.g.byId.get(id)').name);
    w.add(`- **${info.wf.name}**: ${steps.join(' → ')}.`, O.wf(info.wf.id, 'steps'));
  }
  w.blank(c);
  w.add('## Agents', c);
  w.blank(c);
  for (const a of m.usedAgents) w.add(`- \`${m.agentName(a.name)}\` (${a.model ?? 'inherit'}): ${endDot(oneLine(m.sub(a.description)))}`, O.ent('agent', a.name, 'description'));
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
    w.add(servers === 'harness' ? 'Their MCP servers are merged into `.mcp.json` (your own servers are kept). The harness holds no credentials:' : 'FlowBench\'s engine gives their MCP servers to each agent session; the harness writes none into `.mcp.json` and holds no credentials:', c);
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
