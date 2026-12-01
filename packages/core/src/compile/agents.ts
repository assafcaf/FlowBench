/** Agent files: `payload/claude/agents/<ns><name>.md` (+ bundled files) and the runner agent. */
import type { AgentDef, FileEntry, HookDef } from '@flowbench/schema';
import { LineWriter, yamlField } from '../text/index.js';
import { entryOf } from './files.js';
import { O, type Model } from './model.js';
import { FB, paramLine } from './fbsh.js';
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
  roleBody(m, a, w, 'native');
  return [entryOf(`payload/claude/agents/${name}.md`, w)];
}

/** An agent's bundled files, shared by every target: `.flowbench/files/<agent>/…`. */
export function emitAgentFiles(a: AgentDef): FileEntry[] {
  return (a.files ?? []).map((f) => entryOf(`payload/flowbench/files/${a.name}/${f.path}`, new LineWriter().add(f.content, ENTITY(a, 'files')), f.executable ?? false));
}

/** What an agent's steps need beyond its job: dispatching, talking while others run, skills, asking. */
function needsOf(m: Model, a: AgentDef): { dispatches: boolean; talks: boolean; skills: boolean; ask: boolean } {
  const n = { dispatches: false, talks: false, skills: (a.skills ?? []).length > 0, ask: false };
  for (const { info, s } of m.agentSteps()) {
    if (s.agent !== a.name) continue;
    const wf = info.wf.id;
    if (info.g.succ.get(s.id)!.some((c) => c.kind === 'dispatch')) n.dispatches = true;
    if ([...m.messagesFrom(wf, s.id), ...m.messagesTo(wf, s.id)].some((c) => m.messageMode(wf, c) === 'live') || m.peersOf(wf, s.id).length) n.talks = true;
    if ((s.skills ?? []).length) n.skills = true;
    if (s.canAskHuman) n.ask = true;
  }
  return n;
}

/**
 * The neutral role of an agent for exec targets (Codex, Pi): `.flowbench/agents/<name>.md`,
 * no frontmatter. The launcher passes it as the system prompt with the model, tools and sandbox;
 * its "How you are run" maps the job file's Claude Code words onto `fb.sh`.
 */
export function emitRole(m: Model, a: AgentDef): FileEntry {
  const w = new LineWriter();
  roleBody(m, a, w, 'exec');
  return entryOf(`payload/flowbench/agents/${m.agentName(a.name)}.md`, w);
}

function roleBody(m: Model, a: AgentDef, w: LineWriter, mode: 'native' | 'exec'): void {
  const { added } = m.toolsOf(a);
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
      const proof = r.check && !m.engine ? ' Your job file names the check that proves it; run it before you report.' : '';
      w.add(`- ${oneLine(m.prose(r.text).text)} (rule ${r.name})${proof}`, O.ent('rule', r.name, 'text'));
    }
  }

  if (a.files?.length) {
    w.blank(ENTITY(a, 'files'));
    w.add('## Your files', ENTITY(a, 'files'));
    w.blank(ENTITY(a, 'files'));
    w.add(`Reference files for you are in \`.flowbench/files/${a.name}/\`:`, ENTITY(a, 'files'));
    for (const f of a.files) w.add(`- \`.flowbench/files/${a.name}/${f.path}\``, ENTITY(a, 'files'));
  }

  // the app's engine adds no words of its own: the agent is its definition and nothing else
  if (m.engine) return;
  const c = O.compiler('how-you-are-run');
  w.blank(c);
  w.add('## How you are run', c);
  w.blank(c);
  if (mode === 'native') w.add('You are dispatched with a run id and a job file. Read the job file first and do only that job.', c);
  else w.add(`\`${FB} dispatch\` starts you headless, with a run id and a job file in your prompt; nobody reads your messages until you end. Read the job file first and do only that job.`, c);
  w.add(`Run \`${FB} log <run> "<note>"\` for anything the human should see.`, c);
  w.add('End with exactly the one REPORT line your job file gives, and nothing after it.', c);
  if (mode === 'exec') execNotes(m, a, w);
  if (a.workspace === 'worktree') {
    w.blank(ENTITY(a, 'workspace'));
    w.add(
      'You work in your own git worktree, on its own branch: commit your code there and never switch branches. The run files (`.work/runs/<run>/…`) live in the main checkout, which you cannot write to: read a run file at the path `' +
        FB +
        ' path <run> <relpath>` prints, and write one with `' +
        FB +
        ' put <run> <relpath> < <file>`. Your job file gives each command.',
      ENTITY(a, 'workspace'),
    );
  }
  if (a.workspace === 'readonly') {
    w.blank(ENTITY(a, 'workspace'));
    w.add('You only read the repository: you cannot edit or write files.', ENTITY(a, 'workspace'));
  }
  if (mode === 'native' && a.memory && a.memory !== 'none') {
    w.blank(ENTITY(a, 'memory'));
    w.add(`You keep a ${a.memory} memory: note what helps the next run, never run state or secrets.`, ENTITY(a, 'memory'));
  }
  if (mode === 'native' && added.length) {
    w.blank(c);
    w.add('Tools the compiler added for you:', O.compiler('tools'));
    for (const x of added) w.add(`- \`${x.tool}\`: ${x.why}.`, x.origin);
  }
}

/** Exec mode: the job files speak Claude Code's tools; say what each one is here. */
function execNotes(m: Model, a: AgentDef, w: LineWriter): void {
  const c = O.compiler('how-you-are-run');
  const n = needsOf(m, a);
  if (n.ask) w.add('When your job lets you ask the user and you end with an `ASK` REPORT line, the answer comes back as your next prompt, in this same session.', c);
  if (n.skills) {
    const names = (a.skills ?? []).map((s) => `\`${m.ns}${s}\` (\`.agents/skills/${m.ns}${s}/SKILL.md\`)`);
    if (names.length) w.add(`Your skills: ${names.join(', ')}. Read a skill's SKILL.md when your work calls for it and follow it.`, ENTITY(a, 'skills'));
    w.add('Where your job file says "Skill tool", read that skill\'s `.agents/skills/<name>/SKILL.md` and follow it.', c);
  }
  if (n.dispatches)
    w.add(
      `Where your job file says to dispatch an agent with the Agent tool, run \`${FB} dispatch <run> <workflow>.<step> <agent> <job file>\` instead (the step is the name it gives, without \`-<n>\`; for a list, add \`--each <list file> --max <n>\`): it runs that agent and prints its REPORT line(s).`,
      c,
    );
  if (n.talks)
    w.add('There is no SendMessage here, and no agent runs at the same time as you: where your job file says to send a note with SendMessage, only leave it with `fb.sh post` as it says, and read your notes with `fb.sh inbox`.', c);
}

/** The generated agent that runs one copy of a nested workflow (a dispatched workflow block). */
export function emitRunner(m: Model): FileEntry {
  const c = O.compiler('workflow-runner');
  const w = new LineWriter();
  w.add('---', c);
  w.add(yamlField('name', `${m.ns}workflow-runner`), c);
  w.add(yamlField('description', 'Runs one copy of a nested FlowBench workflow by following its orchestrator skill. Dispatched by an orchestrator; not for direct use.'), c);
  w.add(yamlField('model', 'inherit'), c);
  w.add('---', c);
  w.add('You run one copy of a nested workflow for a FlowBench run.', c);
  w.blank(c);
  w.add('Your prompt gives the run id, the orchestrator skill to follow, your copy id `<copy>` (the number after `Copy`, maybe with dashes: `3`, `3-2`) and your item.', c);
  w.add('1. Use the Skill tool on that skill with the run id and follow it to its end. You are its orchestrator: dispatch its agents, never do their work.', c);
  w.add('2. Every `fb.sh` state key you use while you run this copy gets your copy id right after its workflow id, so copies never share state and the run shows each one: `<workflow>.<step>` becomes `<workflow>.<copy>.<step>` (and `<workflow>.<step>.<n>` becomes `<workflow>.<copy>.<step>.<n>`). This holds for every key: steps, checks, scripts, gates, loops, halts, and the keys of any workflow your skill runs in this session.', c);
  w.add('3. Start every prompt you give an agent with `Run <run>. Copy <copy>.`, then the prompt your skill gives (without its own `Run <run>.`).', c);
  w.add('4. Where your skill dispatches copies of another workflow, each of those gets the copy id `<copy>-<n>` instead of `<n>`.', c);
  w.add('5. Where your skill names a path with `<copy>`, put your copy id there: each copy writes its files in its own folder (`copies/<copy>/…`), so parallel copies never overwrite each other. The orchestrator merges them when every copy is done.', c);
  w.add('6. The item is the input the skill reads from its Trigger; where the skill names the list file, work on your item only.', c);
  w.add('7. When the skill says `WORKFLOW <workflow> DONE`, end with `REPORT <name> DONE`, where `<name>` is the instance name in your prompt. If it halts or fails, end with `REPORT <name> BLOCKED <reason>`.', c);
  return entryOf(`payload/claude/agents/${m.ns}workflow-runner.md`, w);
}
