/**
 * Skills: the entry skill per root Trigger, the orchestrator per workflow, and library skills.
 * The orchestrator is the control flow in prose (04-architecture §4 steps 3-7): stages in
 * order, one report → action table per step, loop counters and gate records through fb.sh.
 */
import type { AgentStep, CheckStep, Connection, EndStep, FileEntry, GateStep, Origin, ScriptStep, SkillDef, Slug, Step, TriggerStep, WorkflowStep } from '@flowbench/schema';
import { decisionsOf } from '../graph/index.js';
import { LineWriter, yamlField } from '../text/index.js';
import { nativeDispatcher, type Dispatcher } from './dispatch.js';
import { entryOf } from './files.js';
import { itemsText, jobPath } from './jobs.js';
import { CHECK_FAIL, CHECK_PASS, FB, MERGE_TRIES, O, cell, decap, endDot, escapeRe, forOrchestrator, keyOf, oneLine, paramLine, relRun, COPY_DIR, gathered, type Model, type WfInfo } from './model.js';

const KIND_WORD: Record<Step['kind'], string> = {
  trigger: 'Trigger',
  agent: 'Agent step',
  script: 'Script',
  check: 'Script · pass/fail',
  gate: 'Gate',
  workflow: 'Workflow',
  end: 'End',
};

export const commandOf = (m: Model, t: TriggerStep) => m.ns + (t.command ?? t.id);
/** Every Trigger a person (or a schedule or event) starts: one command each, across all the
 *  started workflows of the file, the main workflow first. */
export const rootTriggers = (m: Model): TriggerStep[] =>
  m.wfs.filter((i) => i.isRoot).flatMap((i) => i.g.steps.filter((s): s is TriggerStep => s.kind === 'trigger' && s.on !== 'called'));
/** The started workflow a Trigger belongs to. */
export const triggerWf = (m: Model, t: TriggerStep): WfInfo => m.wfs.find((i) => i.g.steps.includes(t)) ?? m.info(m.file.root);

/** The last line a step's performer prints, as the regex the manifest carries. */
export function reportLineOf(m: Model, wf: Slug, s: Step): string {
  const key = escapeRe(keyOf(wf, s.id));
  const inst = escapeRe(s.id) + (m.itemized(wf, s.id) ? '(-[0-9]+)?' : '');
  switch (s.kind) {
    case 'agent':
      return `^REPORT ${inst} (DONE|BLOCKED${s.canAskHuman ? '|ASK' : ''})( .*)?$`;
    case 'check':
      return `^VERDICT (PASS|FAIL) ${key}( exit=[0-9]+)?$`;
    case 'script':
      return `^SCRIPT (OK|FAILED) ${key}( exit=[0-9]+)?$`;
    case 'gate':
      return `^GATE ${key} (${decisionsOf(s).map(escapeRe).join('|')})$`;
    case 'workflow':
      return m.dispatchIn(wf, s.id) ? `^REPORT ${inst} (DONE|BLOCKED)( .*)?$` : `^WORKFLOW ${escapeRe(s.workflow)} (DONE|FAILED|HALTED)( .*)?$`;
    case 'trigger':
      if (s.on === 'called') return `^WORKFLOW ${escapeRe(wf)} START$`;
      return m.info(wf).isCalled ? `^((RUN|RESUME) [A-Za-z0-9_.-]+|WORKFLOW ${escapeRe(wf)} START)$` : '^(RUN|RESUME) [A-Za-z0-9_.-]+$';
    case 'end':
      return `^STEP ${key} done$`;
  }
}

const code = (s: string) => '`' + s + '`';
const fbc = (args: string) => code(`fb.sh ${args}`);
const onePath = (p: string) => code(forOrchestrator(p)) + (p.includes('{item}') ? ' (one per item)' : '');
const pathsOf = (refs: Array<{ path: string }>) => refs.map((r) => onePath(r.path)).join(', ');
/** A text inside double quotes on a shell line: `"` and backticks become `'` (a backtick would
 *  also end the Markdown code span), `\` and `$` are escaped, so bash passes it as written. */
export const shellQuote = (s: string) => '"' + s.replace(/["`]/g, "'").replace(/[\\$]/g, (c) => '\\' + c) + '"';
/** A path for `fb.sh wait --show`: a path per item, per try or per copy (`copies/*`) names its folder, since `<n>` is no shell word. */
const showPath = (p: string) => {
  const i = p.search(/\{(item|attempt)\}|\*/);
  return forOrchestrator(i < 0 ? p : p.slice(0, i).replace(/\/[^/]*$/, '') || '.');
};

/* ──────────────── entry skill ──────────────── */

export function emitEntry(m: Model, t: TriggerStep, d: Dispatcher = nativeDispatcher, dir = 'payload/claude/skills'): FileEntry {
  const root = triggerWf(m, t);
  const wf = root.wf.id;
  const so = (f?: string) => O.step(wf, t.id, f);
  const c = O.compiler('entry');
  const name = commandOf(m, t);
  const w = new LineWriter();
  w.add('---', c);
  w.add(yamlField('name', name), so('command'));
  const desc = oneLine(m.sub(t.description ?? root.wf.description)) || `Runs ${root.wf.name}`;
  w.add(yamlField('description', `${endDot(desc)} Starts the FlowBench workflow "${root.wf.name}".`), t.description ? so('description') : O.wf(wf, 'description'));
  if (t.argumentHint) w.add(yamlField('argument-hint', t.argumentHint), so('argumentHint'));
  w.add(yamlField('disable-model-invocation', true), c);
  w.add('---', c);
  w.add(d.mode === 'native' ? `# /${name}` : `# ${name}`, so('name'));
  w.blank(c);
  w.add(`Starts a run of "${root.wf.name}": ${decap(endDot(oneLine(m.sub(root.wf.description))))}`, O.wf(wf, 'description'));
  if (t.on === 'schedule' || t.on === 'event') {
    w.blank(so('on'));
    w.add(`This Trigger is meant to run ${t.on === 'schedule' ? `on a schedule (${t.schedule ?? 'not set'})` : `on an event (${t.event ?? 'not set'})`}; this version has no scheduler, so a person starts it with /${name}.`, so('on'));
  }
  w.blank(c);
  w.add(`\`fb.sh\` below is short for \`${FB}\`; run it exactly as written.`, c);
  w.blank(c);
  w.add(`1. Check the harness: ${fbc(`preflight --workflow ${wf}`)}. If its last line is \`PREFLIGHT FAILED <n>\`, show the user its output and stop (harness files must be committed before a run). Show the user any \`WARN\` line and go on.`, c);
  w.add(`2. Start the run: ${fbc(`run-start ${name}`)}. Its last line is one of these (a line \`BRANCH <name>\` before it names the run's own branch, which it has checked out):`, c);
  w.add(`   - \`RUN <id>\`: a new run. Go to step 3.`, c);
  w.add(`   - \`RESUME <id>\`: an unfinished run of ${d.mode === 'native' ? '/' : ''}${name} exists. Ask the user whether to resume it or start a new one. To resume, skip step 3. For a new one, run ${fbc(`run-start ${name} --new`)} and use the id on its \`RUN <id>\` line.`, c);
  w.add(`   - neither (it printed a \`fb.sh: …\` message instead): show the user the message and stop. A new run starts on a new branch from the default branch and needs a clean working tree, so the message says what to commit or stash first.`, c);
  const outs = root.ports.get(t.id)?.outputs ?? [];
  if (outs.length) {
    w.add(`3. Write the input of the run, from what the user typed after ${d.mode === 'native' ? `/${name} ($ARGUMENTS)` : `the ${name} command`}. If that is the path of an existing file, use the file's content; if it is empty, ask the user for it first.`, so('outputs'));
    for (const p of outs) {
      const art = p.artifact ? m.artifacts.get(p.artifact) : undefined;
      const path = forOrchestrator(m.outPaths(wf, t.id, p.name)[0]!.path).replace('$RUN', '<id>');
      w.add(`   - ${p.name}${art ? ` (${decap(oneLine(m.sub(art.description)))})` : ''}: write it to \`${path}\`.`, so('outputs'));
    }
  } else {
    w.add(`3. This run takes no input; nothing to write.`, c);
  }
  w.add(`4. ${d.useSkill(root.skill, '`<id>`')}, and follow it until the run ends or halts. Never do a step's work yourself, and never switch branches during the run.`, O.wf(wf, 'id'));
  return entryOf(`${dir}/${name}/SKILL.md`, w);
}

/* ──────────────── library skill ──────────────── */

export function emitSkill(m: Model, k: SkillDef, root = 'payload/claude/skills'): FileEntry[] {
  const o = (f: string) => O.ent('skill', k.name, f);
  const c = O.compiler('frontmatter');
  const w = new LineWriter();
  w.add('---', c);
  w.add(yamlField('name', m.ns + k.name), o('name'));
  w.add(yamlField('description', oneLine(m.sub(k.description))), o('description'));
  if (k.invocation === 'auto') w.add(yamlField('user-invocable', false), o('invocation'));
  if (k.invocation === 'manual') w.add(yamlField('disable-model-invocation', true), o('invocation'));
  if (k.allowedTools?.length) w.add(yamlField('allowed-tools', k.allowedTools.join(', ')), o('allowedTools'));
  if (k.context === 'fork') w.add(yamlField('context', 'fork'), o('context'));
  w.add('---', c);
  w.add(m.prose(k.instructions).text.trim(), o('instructions'));
  for (const p of m.prose(k.instructions).params) {
    w.blank(O.ent('param', p.name));
    w.add(paramLine(p), O.ent('param', p.name));
  }
  const dir = `${root}/${m.ns}${k.name}`;
  const out = [entryOf(`${dir}/SKILL.md`, w)];
  for (const f of k.files ?? []) out.push(entryOf(`${dir}/${f.path}`, new LineWriter().add(f.content, o('files')), f.executable ?? false));
  return out;
}

/* ──────────────── orchestrator ──────────────── */

const SEE_HALT = 'then ask the user as "Halt" says';

class Orch {
  readonly w = new LineWriter();
  readonly wf: Slug;
  constructor(
    readonly m: Model,
    readonly info: WfInfo,
    readonly d: Dispatcher,
  ) {
    this.wf = info.wf.id;
  }
  name(id: Slug) {
    return this.info.g.byId.get(id)?.name ?? id;
  }
  stage(id: Slug) {
    return this.info.st.stageOf.get(id) ?? 0;
  }
  /** "Stage 2 (Plan)" */
  where(id: Slug) {
    return `Stage ${this.stage(id)} ("${this.name(id)}")`;
  }
  key(id: Slug) {
    return keyOf(this.wf, id);
  }
  add(text: string, o: Origin) {
    this.w.add(text, o);
  }
  blank(o: Origin) {
    this.w.blank(o);
  }
  halt(key: string, reason: string) {
    return `halt: ${fbc(`halt $RUN ${key} "${reason}"`)}, ${SEE_HALT}`;
  }

  /** What happens when a loop is taken; `feedback` is the attempt's --feedback option. */
  loopText(c: Connection, feedback: string, haltKey: string): string {
    const max = c.maxAttempts ?? 1;
    const lk = this.key(c.id);
    const resets = this.m.loopResets(this.wf, c).join(' ');
    const exhausted = c.onExhausted ? `go to ${this.where(c.onExhausted)}` : this.halt(haltKey, `sent back ${max} times`);
    return (
      `${fbc(`attempt $RUN ${lk} ${max} ${feedback} ${resets}`)}. On \`ATTEMPT <k>/${max}\`: go back to ${this.where(c.to.step)} ` +
      `and add the line \`Retry <k>/${max} · loop ${lk}\` to its prompt. On \`EXHAUSTED ${max}/${max}\`: ${exhausted}.`
    );
  }

  /** "go on" plus the steps a branch leaves out. */
  goOn(id: Slug, port: string, ports: string[]): string {
    const targets = this.info.g.succ.get(id)!.filter((c) => c.from.port === port).map((c) => c.to.step);
    const skips = this.m.skipsFor(this.wf, id, port, ports);
    const to = targets.length ? ` with ${[...new Set(targets)].map((t) => `"${this.name(t)}"`).join(', ')}` : '';
    const skip = skips.length ? `; skip ${skips.map((s) => `"${this.name(s)}" (${fbc(`step $RUN ${this.key(s)} skip`)})`).join(', ')}` : '';
    return `go on${to}${skip}`;
  }

  head(s: Step, extra = '') {
    const so = O.step(this.wf, s.id, 'name');
    this.blank(so);
    this.add(`### ${s.name} · ${KIND_WORD[s.kind]}${extra}`, so);
    this.blank(so);
    if (s.description) this.add(oneLine(this.m.sub(s.description)), O.step(this.wf, s.id, 'description'));
  }

  ioLine(s: Step) {
    const ports = this.info.ports.get(s.id)!;
    const ins = ports.inputs.map((p) => this.m.inPaths(this.wf, s.id, p.name)).flat();
    const outs = ports.outputs.filter((p) => !p.fixed).map((p) => this.m.outPaths(this.wf, s.id, p.name)).flat();
    const parts = [`Key \`${this.key(s.id)}\``];
    if (ins.length) parts.push(`reads ${pathsOf(ins)}`);
    if (outs.length) parts.push(`writes ${pathsOf(outs)}`);
    this.add(parts.join(' · ') + '.', O.step(this.wf, s.id, 'inputs'));
    this.blank(O.step(this.wf, s.id, 'inputs'));
  }

  table(headers: string[], rows: Array<{ cells: string[]; o: Origin }>, o: Origin) {
    this.add(`| ${headers.join(' | ')} |`, o);
    this.add(`|${headers.map(() => '---').join('|')}|`, o);
    for (const r of rows) this.add(`| ${r.cells.map(cell).join(' | ')} |`, r.o);
  }

  /** `fb.sh commit` before work that starts in a worktree (worktrees start from the last commit). */
  commitLine(n: number, s: Step) {
    this.add(
      `${n}. ${fbc(`commit $RUN "${this.wf}: before ${s.name}"`)}. Worktrees start from the last commit, so this lets the agents see every file written so far. Go on after \`COMMITTED <sha>\` or \`NOTHING TO COMMIT\`.`,
      O.ent('agent', (s as AgentStep).agent ?? '', 'workspace'),
    );
  }

  /** Merge loops (`<step key>.merge`): a conflicting branch goes back to its owner. */
  readonly merges: Array<{ key: string; step: Slug; itemized: boolean }> = [];

  /** Merge the worktree branches of a step's instances into the run branch; a branch that
   *  conflicts goes back to its owner through the step's merge loop (when this orchestrator
   *  dispatched it), else the run halts. */
  integrateLines(n: number, s: Step, itemized: boolean, fromLog: boolean, when = '') {
    const k = this.key(s.id);
    const o = O.ent('agent', (s as AgentStep).agent, 'workspace');
    const lk = `${k}.merge`;
    const which = itemized
      ? fromLog
        ? `with the branch of every item, in item order: for each \`${k}.<n>\`, the last \`branch=\` that \`.work/runs/$RUN/log.md\` records for it`
        : `with the branch of every item, in item order. An item done in an earlier session has its branch in \`.work/runs/$RUN/log.md\`: the last \`branch=\` recorded for \`${k}.<n>\``
      : `with the branch it reported (after a resume: the last \`branch=\` that \`.work/runs/$RUN/log.md\` records for \`${k}\`)`;
    const lead = when ? `${when} bring` : 'Bring';
    this.add(`${n}. ${lead} the work onto the run branch: ${fbc('integrate $RUN <branch> …')} ${which}. Its last line decides:`, o);
    this.blank(o);
    this.table(
      ['Last line', 'Do'],
      [
        { cells: [code('INTEGRATE OK <count>'), `${fbc(`step $RUN ${k} done`)}, then go on`], o },
        { cells: [code('INTEGRATE FAILED <branch>'), fromLog ? `${this.halt(k, '<branch> conflicts with the run branch')}. On retry (the user may resolve the conflict first), run the integrate line again` : this.mergeText(s, itemized, lk)], o },
      ],
      O.compiler('table'),
    );
    if (!fromLog) this.merges.push({ key: lk, step: s.id, itemized });
  }

  /** The `INTEGRATE FAILED` row of a step this orchestrator dispatched: its merge loop. */
  mergeText(s: Step, itemized: boolean, lk: string): string {
    const k = this.key(s.id);
    const agent = this.m.agentName((s as AgentStep).agent);
    const fbText = 'Your branch <branch> conflicts with the run branch. Your new worktree starts from the run branch: merge <branch> into it (git merge <branch>), resolve every conflict so that both changes work, commit, and report with your new branch.';
    const who = itemized ? `item \`<n>\` (the item whose branch is \`<branch>\`)` : 'the step';
    return (
      `\`<branch>\` conflicts with work already on the run branch, so it goes back to its owner: ${fbc(`attempt $RUN ${lk} ${MERGE_TRIES} --feedback "${fbText}" ${k}${itemized ? '.<n>' : ''}`)}. ` +
      `On \`ATTEMPT <k>/${MERGE_TRIES}\`: ${this.d.redispatch(agent, who, `Retry <k>/${MERGE_TRIES} · loop ${lk}`)}; ` +
      `then run the integrate line again with every ${itemized ? "item's branch, the new one for `<n>`" : 'branch, the new one in place of `<branch>`'} (branches already on the run branch merge as no-ops). ` +
      `On \`EXHAUSTED ${MERGE_TRIES}/${MERGE_TRIES}\`: ${this.halt(k, '<branch> conflicts with the run branch')}. On retry: if the user merged it by hand, run the integrate line again; otherwise retry as "Halt" says`
    );
  }

  /** The prompt suffix naming the Agent-tool names of the steps this one talks to live. */
  talkTo(id: Slug): string {
    const live = this.m.liveWith(this.wf, id);
    return live.length && this.d.mode === 'native' ? `. Talk to: <the names you gave ${live.map((x) => `"${this.name(x)}"`).join(', ')}>` : '';
  }

  agentStep(s: AgentStep) {
    const m = this.m;
    const wf = this.wf;
    const so = (f?: string) => O.step(wf, s.id, f);
    const agent = m.agentName(s.agent);
    const disp = m.dispatchIn(wf, s.id);
    const itemized = m.itemized(wf, s.id);
    const byAgent = m.dispatcher(wf, s.id);
    const wt = m.inWorktree(s);
    this.head(s, ` (agent \`${agent}\`${itemized ? ', one per item' : ''}${wt ? ', each in its own git worktree' : ''})`);
    this.ioLine(s);
    if (byAgent) {
      const o = O.conn(wf, disp!.id);
      this.add(`"${byAgent.name}" starts this step itself (its job file says how); you do not dispatch it.`, o);
      if (wt) {
        this.add(`When "${byAgent.name}" reports DONE:`, o);
        this.blank(o);
        this.integrateLines(1, s, itemized, true);
      } else this.add(`When "${byAgent.name}" reports DONE, run ${fbc(`step $RUN ${this.key(s.id)} done`)} if it is not recorded yet.`, o);
      return;
    }
    const me = m.instanceName(wf, s.id);
    const prompt = `Run $RUN. Job: ${jobPath(wf, s.id)}${itemized ? `. Item <n>: <the item's line>` : ''}${this.talkTo(s.id)}`;
    const done = fbc(`step $RUN ${this.key(s.id)}${itemized ? '.<n>' : ''} done${wt ? ' "branch=<branch>"' : ''}`);
    const one = { agent, me, key: this.key(s.id), job: jobPath(wf, s.id), prompt };
    let n = 1;
    this.add(`${n++}. ${fbc(`step $RUN ${this.key(s.id)} start`)}`, so());
    if (m.startsWorktree(wf, s)) this.commitLine(n++, s);
    if (itemized && disp) {
      const o = O.conn(wf, disp.id, 'forEach');
      const list = pathsOf(m.outPaths(wf, disp.from.step, disp.forEach!));
      const src = m.outPaths(wf, disp.from.step, disp.forEach!)[0]!.path;
      const rel = relRun(src);
      const [first, second] = this.d.each({ ...one, list, items: itemsText(m, wf, disp), match: m.itemsOf(wf, disp), rel: rel ? forOrchestrator(rel) : undefined, max: disp.fanOut ?? 1, first: disp.join === 'first', doneKey: `${this.key(s.id)}.<n>` });
      if (this.d.mode === 'native')
        this.add(`${n++}. Read the items in ${list}: ${itemsText(m, wf, disp)}. Number them 1, 2, … in file order. Skip each \`<n>\` that ${fbc('state $RUN')} lists as \`STEP ${this.key(s.id)}.<n> done\`.`, o);
      else this.add(`${n++}. The items are in ${list}: ${itemsText(m, wf, disp)}, numbered 1, 2, … in file order.`, o);
      this.add(`${n++}. ${first}`, so('agent'));
      this.add(second!, O.conn(wf, disp.id, 'fanOut'));
    } else {
      this.add(`${n++}. ${this.d.one(one)}`, so('agent'));
    }
    this.add(`${n++}. Act on ${itemized ? "each instance's" : 'its'} last line:`, so());
    this.blank(so());
    const rows: Array<{ cells: string[]; o: Origin }> = [];
    const branch = wt ? ' branch=<branch>' : '';
    rows.push({ cells: [code(`REPORT ${me} DONE${branch}`), itemized || wt ? done : `${done}, then go on`], o: so() });
    if (wt)
      rows.push({
        cells: [`\`REPORT ${me} DONE\` without \`branch=\``, this.d.noBranch(one)],
        o: O.ent('agent', s.agent, 'workspace'),
      });
    if (s.canAskHuman)
      rows.push({
        cells: [code(`REPORT ${me} ASK <question>`), this.d.ask(one)],
        o: so('canAskHuman'),
      });
    rows.push({ cells: [code(`REPORT ${me} BLOCKED <reason>`), this.halt(this.key(s.id), '<reason>')], o: so() });
    const sk = itemized && this.d.skipped ? this.d.skipped(`${this.key(s.id)}.<n>`) : undefined;
    if (sk) rows.push({ cells: [code(sk.line), sk.text], o: O.compiler('report') });
    rows.push({ cells: ['anything else', this.d.anythingElse()], o: O.compiler('report') });
    this.table(['Last line', 'Do'], rows, O.compiler('table'));
    if (itemized && disp) {
      this.blank(O.conn(wf, disp.id, 'join'));
      const first = disp.join === 'first';
      if (wt) {
        this.integrateLines(n++, s, true, false, first ? 'As soon as one instance reports DONE, stop starting new ones and' : 'When every item has reported DONE,');
      } else
        this.add(
          first
            ? `${n++}. As soon as one instance reports DONE, stop starting new ones; run ${fbc(`step $RUN ${this.key(s.id)} done`)} and go on.`
            : `${n++}. When every item has reported DONE, run ${fbc(`step $RUN ${this.key(s.id)} done`)} and go on.`,
          O.conn(wf, disp.id, 'join'),
        );
    } else if (wt) {
      this.blank(so());
      this.integrateLines(n++, s, false, false);
    }
    for (const x of m.messagesFrom(wf, s.id)) {
      this.blank(O.conn(wf, x.id));
      const to = this.name(x.to.step);
      const mode = m.messageMode(wf, x);
      this.add(
        mode === 'live'
          ? this.d.liveNote(to)
          : mode === 'forward'
            ? `It may leave notes for "${to}" in the run channel; "${to}" reads them when it starts. You need not relay them.`
            : `It may leave notes for "${to}" in the run channel, but "${to}" has already run: nobody reads them in this pass.`,
        O.conn(wf, x.id),
      );
    }
  }

  /** The `<attempt>` paths in `texts`, each as its run-relative template and the placeholder
   *  that stands for the path `fb.sh next-path` prints for it. */
  tries(texts: string[]): Array<{ tpl: string; ph: string }> {
    const rels = new Set<string>();
    for (const t of texts) for (const x of t.matchAll(/[^\s`"]*<attempt>[^\s`"]*/g)) rels.add(x[0].replace(/^\.work\/runs\/\$RUN\//, ''));
    const list = [...rels];
    return list.map((tpl, i) => ({ tpl, ph: list.length > 1 ? `<path-${i + 1}>` : '<path>' }));
  }

  /** `text` with each `<attempt>` path (full or run-relative) replaced by its placeholder. */
  static subTries(text: string, tries: Array<{ tpl: string; ph: string }>): string {
    for (const t of tries) text = text.split('.work/runs/$RUN/' + t.tpl).join(t.ph).split(t.tpl).join(t.ph);
    return text;
  }

  /** One `fb.sh next-path` line per `<attempt>` path: numbers that never restart, so no try
   *  overwrites an earlier try's file. Returns the next item number. */
  nextPathLines(n: number, tries: Array<{ tpl: string; ph: string }>): number {
    for (const t of tries)
      this.add(
        `${n++}. ${fbc(`next-path $RUN ${t.tpl}`)}: its line \`NEXT <path>\` gives \`${t.ph}\` below. Every call gives a new number (loop resets never restart it), so earlier tries' files stay; on a resume of this step's \`failed\` status, add \`--last\` to get the same path again.`,
        O.compiler('attempt'),
      );
    return n;
  }

  scriptStep(s: ScriptStep) {
    const m = this.m;
    const so = (f?: string) => O.step(this.wf, s.id, f);
    const sc = m.scripts.get(s.script)!;
    this.head(s, ` (script \`${sc.name}\`)`);
    this.ioLine(s);
    const opts: string[] = [];
    if (s.timeoutSeconds) opts.push(`--timeout ${s.timeoutSeconds}`);
    for (const [port, how] of Object.entries(s.writes ?? {})) {
      if (how !== 'stdout') continue;
      const p = m.outPaths(this.wf, s.id, port)[0]!.path;
      opts.push(`--stdout ${forOrchestrator(relRun(p) ?? p)}`);
    }
    const args = m.args(this.wf, s).map(forOrchestrator);
    const raw = `script $RUN ${this.key(s.id)} ${opts.map((x) => x + ' ').join('')}${sc.name}${args.length ? ' ' + args.join(' ') : ''}`;
    const tries = this.tries([raw]);
    const cmd = Orch.subTries(raw, tries);
    let n = this.nextPathLines(1, tries);
    this.add(`${n++}. Run ${fbc(cmd)} (it records the step's start and end). ${endDot(oneLine(m.sub(sc.description)))}`, so('script'));
    this.add(`${n++}. Act on its last line:`, so());
    this.blank(so());
    this.table(
      ['Last line', 'Do'],
      [
        { cells: [code(`SCRIPT OK ${this.key(s.id)}`), 'go on'], o: so() },
        { cells: [code(`SCRIPT FAILED ${this.key(s.id)} exit=<code>`), `show the user the last lines of its output, then ${this.halt(this.key(s.id), '<last lines of its output>')}`], o: so() },
      ],
      O.compiler('table'),
    );
  }

  checkStep(s: CheckStep) {
    const m = this.m;
    const wf = this.wf;
    const so = (f?: string) => O.step(wf, s.id, f);
    const sc = m.scripts.get(s.script)!;
    this.head(s, ` (script \`${sc.name}\`)`);
    this.ioLine(s);
    const args = m.args(wf, s).map(forOrchestrator);
    const opt = s.timeoutSeconds ? `--timeout ${s.timeoutSeconds} ` : '';
    const raw = `check $RUN ${this.key(s.id)} ${opt}${sc.name}${args.length ? ' ' + args.join(' ') : ''}`;
    const tries = this.tries([raw]);
    const cmd = Orch.subTries(raw, tries);
    let n = this.nextPathLines(1, tries);
    this.add(`${n++}. Run ${fbc(cmd)} (it records the step). ${endDot(oneLine(m.sub(sc.description)))}`, so('script'));
    this.add(`${n++}. Its last line is the verdict; never judge the output yourself:`, so());
    this.blank(so());
    const ports = [CHECK_PASS, CHECK_FAIL];
    // the fail report is feedback when the script writes it (its args name the fail port)
    const failPath = m.outPaths(wf, s.id, CHECK_FAIL)[0]!.path;
    const rel = relRun(failPath);
    const writesReport = (s.args ?? []).some((x) => /\{\{\s*out\.fail\s*\}\}/.test(x));
    const feedback = writesReport && rel ? Orch.subTries(`--feedback-from ${forOrchestrator(rel)}`, tries) : '--feedback "<the last lines of its output>"';
    const rows = ports.map((p) => {
      const verdict = p === CHECK_PASS ? code(`VERDICT PASS ${this.key(s.id)}`) : code(`VERDICT FAIL ${this.key(s.id)} exit=<code>`);
      const loop = m.loopAt(wf, s.id, p);
      if (loop) return { cells: [verdict, this.loopText(loop, feedback, this.key(s.id))], o: O.conn(wf, loop.id, 'maxAttempts') };
      return { cells: [verdict, this.goOn(s.id, p, ports)], o: so(p) };
    });
    this.table(['Verdict', 'Do'], rows, O.compiler('table'));
  }

  gateStep(s: GateStep) {
    const m = this.m;
    const wf = this.wf;
    const so = (f?: string) => O.step(wf, s.id, f);
    this.head(s);
    this.ioLine(s);
    const ports = this.info.ports.get(s.id)!;
    const show = [...ports.inputs.map((p) => m.inPaths(wf, s.id, p.name)).flat().map((r) => r.path), ...(s.reads ?? []).map((r) => m.readPath(wf, r))];
    const decisions = decisionsOf(s);
    const question = oneLine(m.prose(s.question).text);
    const shown = [...new Set(show)];
    const looped = decisions.filter((d) => m.loopAt(wf, s.id, d));
    // The wait is a file before the question is a chat turn, so a reload or a restart still knows it.
    const wait = [`wait $RUN ${this.key(s.id)} gate ${shellQuote(question)} --answers ${decisions.join(',')}`];
    if (looped.length) wait.push(`--comment-on ${looped.join(',')}`);
    if (shown.length) wait.push(`--show ${[...new Set(shown.map(showPath))].join(',')}`);
    if (s.approvers?.length) wait.push(`--ask ${shellQuote(s.approvers.join(' or '))}`);
    this.add(`1. ${fbc(wait.join(' '))}`, so('question'));
    const who = s.approvers?.length ? ` Ask ${s.approvers.join(' or ')}.` : '';
    this.add(
      `2. Show the user ${shown.map(onePath).join(', ')} and ask: "${question}" The answers are ${decisions.map(code).join(', ')}.${who}`,
      so('question'),
    );
    const ask = looped.length ? ` On ${looped.map(code).join(' or ')}, also ask what must change: that is their comment.` : '';
    this.add(`3. Stop here and wait for the answer. Never decide yourself, and never take silence or a vague reply as an answer: ask again.${ask}`, so('question'));
    this.add('4. Record the answer and act:', so());
    this.blank(so());
    const rows = decisions.map((d) => {
      const loop = m.loopAt(wf, s.id, d);
      const record = fbc(`gate $RUN ${this.key(s.id)} ${d}${loop ? ' "<their comment>"' : ''}`);
      if (loop) return { cells: [code(d), `${record}, then ${this.loopText(loop, '--feedback "<their comment>"', this.key(s.id))}`], o: O.conn(wf, loop.id, 'maxAttempts') };
      return { cells: [code(d), `${record}, then ${this.goOn(s.id, d, decisions)}`], o: so('decisions') };
    });
    this.table(['Answer', 'Do'], rows, O.compiler('table'));
  }

  workflowStep(s: WorkflowStep) {
    const m = this.m;
    const wf = this.wf;
    const so = (f?: string) => O.step(wf, s.id, f);
    const inner = m.info(s.workflow);
    const disp = m.dispatchIn(wf, s.id);
    this.head(s, ` ("${inner.wf.name}")`);
    this.ioLine(s);
    // A workflow people can also start on its own reads its input where its own Trigger wrote
    // it: the block puts its inputs there first, the one change from running it alone.
    const entry = inner.g.steps.find((x): x is TriggerStep => x.kind === 'trigger');
    if (entry && entry.on !== 'called') {
      const copies = (inner.ports.get(entry.id)?.outputs ?? []).flatMap((p) => {
        const from = m.inPaths(wf, s.id, p.name)[0];
        const to = m.outPaths(inner.wf.id, entry.id, p.name)[0];
        return from && to && from.path !== to.path ? [`${onePath(from.path)} to ${onePath(to.path)}`] : [];
      });
      if (copies.length) this.add(`Before you start it, copy ${copies.join(', ')} (it starts at its own Trigger "${entry.name}", which reads from there).`, so('inputs'));
    }
    if (disp) {
      const runner = `${m.ns}workflow-runner`;
      const me = m.instanceName(wf, s.id);
      const o = O.conn(wf, disp.id);
      this.add(`1. ${fbc(`step $RUN ${this.key(s.id)} start`)}`, so());
      if (disp.forEach) {
        this.add(`2. Read the items in ${pathsOf(m.outPaths(wf, disp.from.step, disp.forEach))}: ${itemsText(m, wf, disp)}. Number them 1, 2, … in file order. For each, first ${fbc(`step $RUN ${this.key(s.id)}.<n> start "<the item>"`)} (the item's line as the list has it, so the run shows each copy by its item), then dispatch the \`${runner}\` agent named \`${me}\` with the prompt \`Run $RUN. Skill: ${inner.skill}. Copy <n>. Item <n>: <the item>\`, at most ${disp.fanOut ?? 1} at once (one batch per message).`, o);
      } else {
        this.add(`2. Dispatch the \`${runner}\` agent named \`${me}\` with the prompt \`Run $RUN. Skill: ${inner.skill}. Copy 1.\``, o);
      }
      this.add(`3. Each \`REPORT ${me} DONE\`: ${fbc(`step $RUN ${this.key(s.id)}.<n> done`)}. \`REPORT ${me} BLOCKED <reason>\`: ${this.halt(this.key(s.id), '<reason>')}.`, o);
      // Each copy wrote its files in its own folder: the block's outputs are those files merged.
      const gathers = (m.info(wf).ports.get(s.id)?.outputs ?? []).flatMap((p) => {
        const out = m.outPaths(wf, s.id, p.name)[0]?.path;
        const end = inner.g.steps.find((e) => e.kind === 'end' && (e.inputs ?? []).some((x) => x.name === p.name));
        const per = end ? m.inPaths(inner.wf.id, end.id, p.name)[0]?.path : undefined;
        const outRel = out ? relRun(out) : undefined;
        const perRel = per ? relRun(per) : undefined;
        if (!outRel || !perRel || !gathered(perRel)) return [];
        const tpl = perRel.replace(COPY_DIR, m.copyWfs.has(wf) ? 'copies/{copy}-{n}/' : 'copies/{n}/');
        return [fbc(`gather $RUN ${forOrchestrator(outRel)} ${this.key(s.id)} ${forOrchestrator(tpl)}`)];
      });
      const join = disp.join === 'first' ? 'After the first DONE' : 'When every copy is DONE';
      this.add(
        gathers.length
          ? `4. ${join}: merge what the copies wrote (each copy writes in its own folder; ${gathers.length > 1 ? 'these lines write' : 'this line writes'} the block's output, one section per item): ${gathers.join(', ')}. Then ${fbc(`step $RUN ${this.key(s.id)} done`)} and go on.`
          : `4. ${join}: ${fbc(`step $RUN ${this.key(s.id)} done`)} and go on.`,
        O.conn(wf, disp.id, 'join'),
      );
      return;
    }
    this.add(`1. ${fbc(`step $RUN ${this.key(s.id)} start`)}`, so());
    this.add(`2. ${this.d.useSkill(inner.skill, '`$RUN`')} (on a retry pass, also the \`Retry\` line). Follow it here, in this session, until it says \`WORKFLOW ${inner.wf.id} …\`; then come back to this skill.`, so('workflow'));
    this.add('3. Act on that line:', so());
    this.blank(so());
    this.table(
      ['Line', 'Do'],
      [
        { cells: [code(`WORKFLOW ${inner.wf.id} DONE`), `${fbc(`step $RUN ${this.key(s.id)} done`)}, then go on`], o: so() },
        { cells: [code(`WORKFLOW ${inner.wf.id} FAILED <reason>`), this.halt(this.key(s.id), '<reason>')], o: so() },
        { cells: [code(`WORKFLOW ${inner.wf.id} HALTED <reason>`), 'the run is already halted or abandoned and the user was asked: stop'], o: so() },
      ],
      O.compiler('table'),
    );
  }

  endStep(s: EndStep) {
    const m = this.m;
    const wf = this.wf;
    const so = (f?: string) => O.step(wf, s.id, f);
    const result = s.result ?? 'success';
    this.head(s, ` (${result})`);
    this.ioLine(s);
    let n = 1;
    if (s.deliver) {
      this.add(`${n++}. Deliver. The workflow asks: "${endDot(oneLine(m.prose(s.deliver).text))}" This is the one piece of work you do yourself, and only its part on this machine: pushing is denied, so never push and never open a pull request yourself.`, so('deliver'));
      this.add(
        `   Give the user the commands for the rest. Take the run branch from the \`BRANCH <name>\` line of ${fbc('state $RUN')} and the default branch from ${fbc('default-branch')}, then show: \`git push -u origin <run branch>\` and \`gh pr create --base <default branch> --head <run branch> --title "<one line>" --body-file <file>\`, where \`<file>\` is the run file the delivery names as the description (use \`--fill\` instead when it names none).`,
        so('deliver'),
      );
    }
    this.add(`${n++}. ${fbc(`step $RUN ${this.key(s.id)} done`)}`, so());
    const word = result === 'success' ? 'DONE' : `FAILED ${result}`;
    if (this.info.isRoot && this.info.isCalled) {
      this.add(`${n++}. If a parent workflow called you, say \`WORKFLOW ${wf} ${word}\` and go back to the skill that called you; carry on there. Otherwise (you were started by a command) ${fbc(`log $RUN "Run finished: ${result}"`)}, then tell the user the run is finished (${result}), name its branch and list the files above.`, so('result'));
    } else if (this.info.isRoot) {
      this.add(`${n++}. ${fbc(`log $RUN "Run finished: ${result}"`)}, then tell the user the run is finished (${result}), name its branch and list the files above.`, so('result'));
    } else {
      this.add(`${n++}. Say \`WORKFLOW ${wf} ${word}\` and go back to the skill that called you; carry on there.`, so('result'));
    }
  }

  start(triggers: Step[]) {
    const m = this.m;
    const wf = this.wf;
    const o = O.wf(wf);
    this.blank(o);
    this.add('## Start', o);
    for (const t of triggers as TriggerStep[]) {
      const so = O.step(wf, t.id, 'outputs');
      this.blank(so);
      const outs = this.info.ports.get(t.id)!.outputs;
      const files = outs.map((p) => `${p.name} in ${pathsOf(m.outPaths(wf, t.id, p.name))}`).join('; ');
      if (t.on === 'called') {
        const callers = m.wfs.flatMap((pi) => pi.g.steps.filter((b) => b.kind === 'workflow' && b.workflow === wf).map((b) => `"${b.name}" in "${pi.wf.name}"`));
        this.add(`"${t.name}": this workflow is run by ${callers.join(', ') || 'another workflow'}. Its inputs are already written: ${files || 'none'}.`, so);
        this.add('If you were given a `Retry <k>/<max> · loop <loop>` line, add it to the prompt of every agent you dispatch in this pass.', O.step(wf, t.id, 'on'));
      } else if (this.info.isCalled) {
        this.add(`"${t.name}": the run was started with /${commandOf(m, t)}, or a parent workflow called you (its block copied the inputs here). Its input is already written: ${files || 'none'}.`, so);
        this.add('If you were given a `Retry <k>/<max> · loop <loop>` line, add it to the prompt of every agent you dispatch in this pass.', O.step(wf, t.id, 'on'));
      } else {
        this.add(`"${t.name}": the run was started with /${commandOf(m, t)}. Its input is already written: ${files || 'none'}.`, so);
      }
    }
  }
}

export function emitOrchestrator(m: Model, info: WfInfo, d: Dispatcher = nativeDispatcher, root = 'payload/claude/skills'): FileEntry {
  const wf = info.wf.id;
  const o = new Orch(m, info, d);
  const c = O.compiler('orchestrator');
  const wo = (f?: string) => O.wf(wf, f);
  const callers = rootTriggers(m).filter((t) => !info.isRoot || triggerWf(m, t) === info).map((t) => (d.mode === 'native' ? '/' + commandOf(m, t) : `the \`${commandOf(m, t)}\` command`));
  const entry = callers.join(' or ') || 'its entry command';
  o.add('---', c);
  o.add(yamlField('name', info.skill), wo('id'));
  o.add(
    yamlField('description', `Orchestrator of the FlowBench workflow "${info.wf.name}". ${info.isRoot ? `Started by ${callers.join(', ') || 'its entry command'}${info.isCalled ? ' or called by a parent orchestrator' : ''} with a run id` : 'Called by a parent orchestrator with a run id'}; not for direct use.`),
    wo('name'),
  );
  o.add(yamlField('user-invocable', false), c);
  o.add('---', c);
  o.add(`If you were not given a run id, stop and tell the user to run ${entry}.`, c);
  o.blank(c);
  o.add(`# Orchestrator: ${info.wf.name}`, wo('name'));
  if (info.wf.description) {
    o.blank(c);
    o.add(oneLine(m.sub(info.wf.description)), wo('description'));
  }
  o.blank(c);
  o.add(`You are the orchestrator of "${info.wf.name}". You never do a step's work yourself: you dispatch agents, run scripts through \`fb.sh\`, ask the user at gates, and record every move with \`fb.sh\`.`, c);
  o.blank(c);
  o.add('## How to run this workflow', c);
  o.blank(c);
  o.add('- `$RUN` below stands for your run id: write the id itself in every command (each Bash call is a new shell).', c);
  o.add(`- \`fb.sh\` is short for \`${FB}\`. Run it exactly as written; never edit files under \`.work/runs/\` by hand.`, c);
  o.add(`- The run works on its own branch, which \`fb.sh run-start\` checked out (\`BRANCH <name>\` in ${fbc('state $RUN')}). Never switch branches and never push.`, c);
  o.add(`- First run ${fbc('state $RUN')} and go on as "Resume" says.`, c);
  o.add(`- Go stage by stage, in order. The steps of one stage do not depend on each other: ${d.mode === 'native' ? 'start them in one message' : 'run them one after another'}.`, c);
  for (const l of d.howTo()) o.add(l, c);
  o.add('- Never decide a Gate yourself. Never change what an agent or a script wrote: send the work back through its loop instead.', c);
  o.add(`- A loop counts with \`fb.sh attempt\`, which also clears the state of the steps it re-runs and keeps the feedback (${fbc('feedback $RUN <loop>')} prints it). Trust its \`ATTEMPT\` / \`EXHAUSTED\` line, not your own count.`, c);

  o.blank(c);
  o.add('## Resume', c);
  o.blank(c);
  o.add(`${fbc('state $RUN')} prints \`STEP <key> <status>\` for each step (and each item \`<key>.<n>\`) that has started. Go through the stages in order and treat each step by its status; a step it does not list has not started: run it.`, c);
  o.blank(c);
  o.table(
    ['Status', 'Do'],
    [
      { cells: ['`done`, `skip`', 'skip the step'], o: c },
      { cells: ['`start`', 'run the step again from its first line'], o: c },
      { cells: ['`failed`', 'its check or script failed before you finished its row: do the `VERDICT FAIL` or `SCRIPT FAILED` row of the step again (when the step starts with `fb.sh next-path`, run that line with `--last` first, to get the same path)'], o: c },
      { cells: ['`rejected`', 'a gate answer sent the run back before you finished its row: do the row of the answer that its `GATE` line shows again, with the comment in quotes on that line (ask the user for it only when the line has none)'], o: c },
      { cells: ['`blocked`', 'the run halted here (`HALTED <key> <reason>` says why): tell the user the reason and ask as "Halt" says'], o: c },
    ],
    c,
  );
  o.blank(c);
  o.add(`${fbc('state $RUN')} also prints:`, c);
  o.add('- `GATE <key> <answer> "<comment>"`: the answer a gate got, with the user\'s comment in quotes when there is one.', c);
  o.add('- `RETRY <loop> <k>/<max>`: the run is on try `<k>` of that loop, and the step the loop goes back to (or its item) is not done yet. When you run that step, add the line `Retry <k>/<max> · loop <loop>` to its prompt (for a Workflow step, to its arguments), as if you had just run the loop\'s `fb.sh attempt`; its feedback is stored.', c);
  o.add('- `CHECK <key> <status>`: a check an agent ran inside its own step. It is not a step: leave it out of the table above.', c);
  o.add('- `LOOP <key> <count>`, `HALTED <key> <reason>`, `BRANCH <name>`: loop counts, the halt, the run branch.', c);
  o.add('- `WAIT <key> <kind> "<question>"`: the run was waiting for an answer at that step: ask again as its step (or "Halt") says; the answer may already be in the user\'s next message.', c);

  o.blank(c);
  o.add('## Halt', c);
  o.blank(c);
  o.add(`To halt at a step: ${fbc('halt $RUN <key> "<reason>"')}, tell the user the reason, and ask: retry or abandon? Wait for the answer.`, c);
  o.add(`- Retry: if the step ran out of tries (\`EXHAUSTED\`), run ${fbc('reset-loop $RUN <loop>')} for its loop (see Loops), then do the loop's row again from its \`fb.sh attempt\`, but leave out its \`--feedback\` or \`--feedback-from\` option: fb.sh still holds the latest feedback. Otherwise do the step again from its first line.`, c);
  const both = info.isRoot && info.isCalled;
  o.add(
    both
      ? `- Abandon: ${fbc('abandon $RUN "<their reason>"')}; then, if a parent workflow called you, say \`WORKFLOW ${wf} HALTED abandoned\` and go back to the skill that called you, otherwise tell the user the run is abandoned and stop.`
      : info.isRoot
        ? `- Abandon: ${fbc('abandon $RUN "<their reason>"')}, tell the user the run is abandoned, and stop.`
        : `- Abandon: ${fbc('abandon $RUN "<their reason>"')}, then say \`WORKFLOW ${wf} HALTED abandoned\` and go back to the skill that called you.`,
    c,
  );
  o.add(
    `- No answer now: stop${both ? ` (if a parent workflow called you, say \`WORKFLOW ${wf} HALTED <reason>\` first)` : info.isRoot ? '' : ` (say \`WORKFLOW ${wf} HALTED <reason>\` first)`}. Running ${callers[0] ?? 'the entry command'} again resumes the run.`,
    c,
  );

  // run files
  const rows: Array<{ cells: string[]; o: Origin }> = [];
  for (const s of info.g.steps) {
    if (s.kind === 'trigger' && s.on === 'called') continue;
    for (const p of info.ports.get(s.id)!.outputs) {
      for (const r of m.outPaths(wf, s.id, p.name)) {
        if (r.step !== s.id || r.wf !== wf) continue;
        rows.push({ cells: [p.artifact ?? '(untyped)', code(forOrchestrator(r.path)), `"${s.name}" (${p.name})`], o: O.step(wf, s.id, 'outputs') });
      }
    }
  }
  if (rows.length) {
    o.blank(c);
    o.add('## Run files', c);
    o.blank(c);
    o.table(['Artifact', 'Path', 'Written by'], rows, c);
    const all = rows.map((r) => r.cells[1]!).join(' ');
    const notes: string[] = [];
    if (all.includes('<n>')) notes.push('`<n>` is the item number of a step that runs once per item (1, 2, …).');
    if (all.includes('<copy>')) notes.push('`<copy>` is the copy id from `Copy <copy>` in your prompt (1 when you were not given one): each copy of this workflow keeps its files in its own folder.');
    if (all.includes('<attempt>')) notes.push('`<attempt>` is a number that `fb.sh next-path` gives the step that writes the file: it grows with every try of the run and never restarts.');
    if (notes.length) {
      o.blank(c);
      o.add(notes.join(' '), c);
    }
  }

  info.st.stages.forEach((ids, i) => {
    const steps = ids.map((id) => info.g.byId.get(id)!);
    if (i === 0) {
      o.start(steps.filter((s) => s.kind === 'trigger'));
      const rest = steps.filter((s) => s.kind !== 'trigger');
      if (rest.length) {
        o.blank(c);
        o.add('## Only when sent here', c);
        o.blank(c);
        o.add('These steps run only when a loop or an exhausted loop sends the run to them.', c);
      }
      for (const s of rest) emitStep(o, s);
      return;
    }
    const so = O.compiler('stage');
    o.blank(so);
    o.add(`## Stage ${i} · ${steps.map((s) => s.name).join(' + ')}`, so);
    if (steps.length > 1) {
      o.blank(so);
      o.add(d.parallel(steps.length, steps.map((s) => `"${s.name}"`).join(', ')), so);
      const talk = d.talkNames();
      if (talk && steps.some((s) => m.liveWith(wf, s.id).length)) o.add(talk, so);
    }
    for (const s of steps) emitStep(o, s);
  });

  if (info.g.loops.length || o.merges.length) {
    o.blank(c);
    o.add('## Loops', c);
    o.blank(c);
    o.table(
      ['Loop', 'From', 'Back to', 'At most', 'When exhausted'],
      [
        ...info.g.loops.map((l) => ({
          cells: [
            code(keyOf(wf, l.id)),
            `"${o.name(l.from.step)}" (${l.from.port ?? ''})`,
            `"${o.name(l.to.step)}"`,
            `${l.maxAttempts ?? 1} times`,
            l.onExhausted ? `go to "${o.name(l.onExhausted)}"` : 'halt and ask the user',
          ],
          o: O.conn(wf, l.id, 'maxAttempts'),
        })),
        ...o.merges.map((x) => ({
          cells: [code(x.key), `"${o.name(x.step)}" (a branch that conflicts at integrate)`, `"${o.name(x.step)}"${x.itemized ? ' (that item)' : ''}`, `${MERGE_TRIES} times`, 'halt and ask the user'],
          o: O.ent('agent', (info.g.byId.get(x.step) as AgentStep).agent, 'workspace'),
        })),
      ],
      c,
    );
  }
  return entryOf(`${root}/${info.skill}/SKILL.md`, o.w);
}

function emitStep(o: Orch, s: Step): void {
  switch (s.kind) {
    case 'agent':
      return o.agentStep(s);
    case 'script':
      return o.scriptStep(s);
    case 'check':
      return o.checkStep(s);
    case 'gate':
      return o.gateStep(s);
    case 'workflow':
      return o.workflowStep(s);
    case 'end':
      return o.endStep(s);
    case 'trigger':
      return o.start([s]);
  }
}
