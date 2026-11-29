/** Agent files: `payload/claude/agents/<ns><name>.md` (+ bundled files) and the runner agent. */
import type { AgentDef, FileEntry, HookDef } from '@flowbench/schema';
import { LineWriter, yamlField } from '../text/index.js';
import { entryOf } from './files.js';
import { FB, O, decap, oneLine, scriptFile, type Model } from './model.js';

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
  if (a.memory && a.memory !== 'none') fm('memory', a.memory, 'memory');
  if (a.workspace === 'worktree') fm('isolation', 'worktree', 'workspace');
  if (a.hooks?.length) fm('hooks', hooksYaml(m, a.hooks), 'hooks');
  w.add('---', O.compiler('frontmatter'));

  const sys = m.prose(a.system);
  w.add(sys.text.trim(), ENTITY(a, 'system'));
  for (const p of sys.params) {
    w.blank(O.ent('param', p.name));
    w.add(`\`${p.name}\` differs per repository (${decap(oneLine(p.description))}): print it with \`${FB} config ${p.name}\`.`, O.ent('param', p.name));
  }

  const rules = m.rulesForAgent(a.name);
  if (rules.length) {
    w.blank(O.compiler('rules'));
    w.add('## Rules', O.compiler('rules'));
    w.blank(O.compiler('rules'));
    for (const r of rules) {
      const proof = r.check ? ' Your job file names the check that proves it; run it before you report.' : '';
      w.add(`- ${oneLine(m.prose(r.text).text)} (rule ${r.name})${proof}`, O.ent('rule', r.name, 'text'));
    }
  }

  if (a.files?.length) {
    w.blank(ENTITY(a, 'files'));
    w.add('## Your files', ENTITY(a, 'files'));
    w.blank(ENTITY(a, 'files'));
    w.add(`Reference files for you are in \`.claude/flowbench/files/${a.name}/\`:`, ENTITY(a, 'files'));
    for (const f of a.files) w.add(`- \`.claude/flowbench/files/${a.name}/${f.path}\``, ENTITY(a, 'files'));
  }

  const c = O.compiler('how-you-are-run');
  w.blank(c);
  w.add('## How you are run', c);
  w.blank(c);
  w.add('You are dispatched with a run id and a job file. Read the job file first and do only that job.', c);
  w.add(`Run \`${FB} log <run> "<note>"\` for anything the human should see.`, c);
  w.add('End with exactly the one REPORT line your job file gives, and nothing after it.', c);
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
  if (a.memory && a.memory !== 'none') {
    w.blank(ENTITY(a, 'memory'));
    w.add(`You keep a ${a.memory} memory: note what helps the next run, never run state or secrets.`, ENTITY(a, 'memory'));
  }
  if (added.length) {
    w.blank(c);
    w.add('Tools the compiler added for you:', O.compiler('tools'));
    for (const x of added) w.add(`- \`${x.tool}\`: ${x.why}.`, x.origin);
  }

  const out = [entryOf(`payload/claude/agents/${name}.md`, w)];
  for (const f of a.files ?? []) {
    const fw = new LineWriter().add(f.content, ENTITY(a, 'files'));
    out.push(entryOf(`payload/claude/flowbench/files/${a.name}/${f.path}`, fw, f.executable ?? false));
  }
  return out;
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
  w.add('Your prompt gives the run id, the orchestrator skill to follow, your copy number `<n>` and your item.', c);
  w.add('1. Use the Skill tool on that skill with the run id and follow it to its end. You are its orchestrator: dispatch its agents, never do their work.', c);
  w.add('2. Every `fb.sh` state key in that skill starts with `<workflow>.`; use `<workflow>.<n>.` instead, so copies do not share state.', c);
  w.add('3. The item is the input the skill reads from its Trigger; where the skill names the list file, work on your item only.', c);
  w.add('4. When the skill says `WORKFLOW <workflow> DONE`, end with `REPORT <name> DONE`, where `<name>` is the instance name in your prompt. If it halts or fails, end with `REPORT <name> BLOCKED <reason>`.', c);
  return entryOf(`payload/claude/agents/${m.ns}workflow-runner.md`, w);
}
