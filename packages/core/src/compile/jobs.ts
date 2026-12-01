/** Job files: `payload/flowbench/jobs/<wf>/<step>.md`, one per Agent step. */
import type { AgentStep, Connection, FileEntry, Origin, Param, Slug } from '@flowbench/schema';
import { LineWriter } from '../text/index.js';
import { entryOf } from './files.js';
import { O, type Model, type WfInfo } from './model.js';
import { BRANCH_CMD, FB, keyOf, paramLine } from './fbsh.js';
import { forAgent, relRun } from './paths.js';
import { decap, endDot, oneLine } from '../text/prose.js';

export const jobPath = (wf: Slug, step: Slug, root = '') => `${root ? root.replace(/\\/g, '/').replace(/\/$/, '') + '/' : ''}.flowbench/jobs/${wf}/${step}.md`;

/** "Plan" (a person, at a gate) — how a judge step decides. */
export function judgeWords(m: Model, wf: Slug, id: Slug): string {
  const s = m.info(wf).g.byId.get(id);
  if (!s) return `"${id}"`;
  if (s.kind === 'gate') return `"${s.name}", a person at a gate`;
  if (s.kind === 'check') return `"${s.name}", a script that passes on exit 0`;
  return `"${s.name}"`;
}

function paramLines(w: LineWriter, params: Param[]): void {
  for (const p of params) {
    w.blank(O.ent('param', p.name));
    w.add(paramLine(p), O.ent('param', p.name));
  }
}

/** How to split a list into items: by the artifact's declared item pattern, else per list line. */
export function itemsText(m: Model, wf: Slug, disp: Connection): string {
  const re = m.itemsOf(wf, disp);
  return re
    ? `each line that matches the regular expression \`${re}\` is one item; no other line is an item`
    : 'one item per list line (`- ` or `1. `), or per element of a JSON array';
}

/** Instructions to dispatch a step's target, for an agent that dispatches (04 §4 step 6). */
function dispatchLines(m: Model, w: LineWriter, info: WfInfo, s: AgentStep): void {
  const wf = info.wf.id;
  for (const c of info.g.succ.get(s.id)!) {
    if (c.kind !== 'dispatch') continue;
    const t = info.g.byId.get(c.to.step)!;
    const o = O.conn(wf, c.id);
    const agent = t.kind === 'agent' ? m.agentName(t.agent) : `${m.ns}workflow-runner`;
    const job = t.kind === 'agent' ? `Job: ${jobPath(wf, t.id, m.jobRoot)}` : `Skill: ${m.info((t as { workflow: Slug }).workflow).skill}`;
    w.blank(o);
    w.add(`## Dispatch "${t.name}"`, o);
    w.blank(o);
    w.add(`You start "${t.name}" yourself, with the Agent tool (agent \`${agent}\`).`, o);
    if (c.forEach) {
      const list = m.outPaths(wf, s.id, c.forEach).map((r) => '`' + forAgent(r.path) + '`').join(', ');
      w.add(`1. When your outputs are written, read the items in ${list}: ${itemsText(m, wf, c)}. Number them 1, 2, … in file order.`, o);
      w.add(`2. For each item \`<n>\`, dispatch \`${agent}\` named \`${t.id}-<n>\` with the prompt \`Run <run>. ${t.kind === 'agent' ? '' : 'Copy <n>. '}${job}. Item <n>: <the item>\`.`, o);
      w.add(`3. At most ${c.fanOut ?? 1} at once: dispatch a batch in one message, wait for every report, then the next batch.`, o);
    } else {
      w.add(`1. When your outputs are written, dispatch \`${agent}\` named \`${t.id}\` with the prompt \`Run <run>. ${t.kind === 'agent' ? '' : 'Copy 1. '}${job}\`.`, o);
    }
    const n = c.forEach ? 4 : 2;
    w.add(
      c.join === 'first'
        ? `${n}. Go on as soon as the first instance reports DONE; stop starting new ones.`
        : `${n}. Wait until every instance has reported DONE. If one reports BLOCKED, report BLOCKED yourself with its reason.`,
      o,
    );
    if (m.inWorktree(t))
      w.add(`Each instance works in its own worktree and ends with \`DONE branch=<branch>\`. Record it with \`${FB} step <run> ${keyOf(wf, t.id)}.<n> done "branch=<branch>"\` (the orchestrator merges these branches after you report), and the whole step with \`${FB} step <run> ${keyOf(wf, t.id)} done\`.`, o);
    else
      w.add(`Record each finished instance with \`${FB} step <run> ${keyOf(wf, t.id)}.<n> done\`, and the whole step with \`${FB} step <run> ${keyOf(wf, t.id)} done\`.`, o);
  }
}

export function emitJob(m: Model, info: WfInfo, s: AgentStep): FileEntry {
  const wf = info.wf.id;
  const g = info.g;
  const w = new LineWriter();
  const so = (field?: string): Origin => O.step(wf, s.id, field);
  const c = O.compiler('job');
  const itemized = m.itemized(wf, s.id);
  const me = m.instanceName(wf, s.id);
  const agent = m.agentName(s.agent);
  const key = keyOf(wf, s.id);
  const wt = m.inWorktree(s);
  const code = (x: string) => '`' + x + '`';
  /** A run file this agent reads: in a worktree, through `fb.sh path`. */
  const readAt = (p: string) => {
    const rel = relRun(p);
    return code(forAgent(p)) + (wt && rel ? ` (read it at the path ${code(`${FB} path <run> ${forAgent(rel)}`)} prints)` : '');
  };
  /** How this agent writes a file: in a worktree, run files go through `fb.sh put`. */
  const writeTo = (p: string) => {
    const rel = relRun(p);
    const a = code(forAgent(p));
    if (!wt) return a;
    if (!rel) return `${a}, committed on your branch`;
    return `write it to ${a} in your worktree, then copy it into the run with ${code(`${FB} put <run> ${forAgent(rel)} < ${forAgent(p)}`)} (it prints ${code(`PUT ${forAgent(rel)}`)})`;
  };

  w.add(`# Job: ${s.name}`, so('name'));
  w.blank(c);
  w.add(`Workflow "${info.wf.name}", step \`${s.id}\` (state key \`${key}\`). You run as the \`${agent}\` agent${itemized ? `, one instance per item: you are \`${me}\`, where \`<n>\` is the item number in your prompt` : ''}.`, so('agent'));
  w.add(m.copyWfs.has(wf) ? 'In paths below, `<run>` is the run id and `<copy>` the copy id (`Copy <copy>.`) from your prompt: each copy of this workflow keeps its files in its own folder.' : 'In paths below, `<run>` is the run id from your prompt.', c);
  if (wt)
    w.add('You work in your own git worktree: run files live in the main checkout, so read and write them only as this file says. Never switch branches.', O.ent('agent', s.agent, 'workspace'));
  if (s.description) w.add(oneLine(m.sub(s.description)), so('description'));

  const ports = info.ports.get(s.id)!;
  if (ports.inputs.length || (s.reads ?? []).length) {
    w.blank(c);
    w.add('## Inputs', c);
    w.blank(c);
    for (const p of ports.inputs) {
      const conns = g.wf.connections.filter((x) => x.to.step === s.id && x.to.port === p.name);
      const art = p.artifact ? m.artifacts.get(p.artifact) : undefined;
      const what = art ? `${art.name}: ${decap(oneLine(m.sub(art.description)))}` : 'untyped';
      const opt = p.required ? '' : ', optional';
      const disp = conns.find((x) => x.kind === 'dispatch' && x.forEach);
      const msg = conns.filter((x) => x.kind === 'message');
      const o = so('inputs');
      if (disp) {
        const list = m.inPaths(wf, s.id, p.name).map((r) => code(forAgent(r.path))).join(', ');
        w.add(`- ${p.name} (${what}${opt}): your item is the \`Item <n>:\` line of your prompt, one entry of ${list}. Work on that item only.`, O.conn(wf, disp.id, 'forEach'));
      } else if (msg.length && msg.length === conns.length) {
        const from = msg.map((x) => `"${g.byId.get(x.from.step)!.name}"`).join(', ');
        w.add(`- ${p.name} (${what}${opt}): notes from ${from} come through the run channel; see Messages.`, O.conn(wf, msg[0]!.id));
      } else {
        const paths = m.inPaths(wf, s.id, p.name).map((r) => readAt(r.path));
        w.add(`- ${p.name} (${what}${opt}): ${paths.join(', ') || 'given in your prompt'}`, o);
      }
    }
    for (const r of s.reads ?? []) {
      const art = m.artifacts.get(r);
      w.add(`- ${r} (context only${art ? `: ${decap(oneLine(m.sub(art.description)))}` : ''}): ${readAt(m.readPath(wf, r))}`, so('reads'));
    }
  }

  w.blank(c);
  w.add('## Task', c);
  w.blank(c);
  const task = m.prose(s.task);
  w.add(task.text.trim(), so('task'));
  paramLines(w, task.params);
  if (s.limits?.maxTurns) {
    w.blank(so('limits'));
    w.add(`Finish this job within ${s.limits.maxTurns} turns.`, so('limits'));
  }

  const skills = (s.skills ?? []).map((k) => m.skills.get(k)).filter((k) => k !== undefined);
  if (skills.length) {
    w.blank(so('skills'));
    w.add(`Use these skills for this job (Skill tool): ${skills.map((k) => `\`${m.ns}${k.name}\``).join(', ')}.`, so('skills'));
  }

  const outs = ports.outputs;
  if (outs.length) {
    w.blank(c);
    w.add('## Write these', c);
    w.blank(c);
    const msgPorts = new Set(m.messagesFrom(wf, s.id).map((x) => x.from.port));
    for (const p of outs) {
      const art = p.artifact ? m.artifacts.get(p.artifact) : undefined;
      const raw = m.outPaths(wf, s.id, p.name)[0]!.path;
      const path = forAgent(raw);
      const what = art ? `${art.name}: ${decap(oneLine(m.sub(art.description)))}` : 'untyped';
      const only = msgPorts.has(p.name) && !g.succ.get(s.id)!.some((x) => x.from.port === p.name) ? ' Only when you have a note to send; see Messages.' : '';
      w.add(`- ${p.name} (${what}): ${writeTo(raw)}.${only}`, so('outputs'));
      if (art?.items) w.add(`  Write each item as one line that matches the regular expression \`${art.items}\`; no other line may match it.`, O.ent('artifact', art.name, 'items'));
      if (art?.template) w.add(`  Follow the template \`.flowbench/artifacts/${art.name}.md\`.`, O.ent('artifact', art.name, 'template'));
      const v = art?.validator ? m.scripts.get(art.validator) : undefined;
      if (art && v)
        w.add(
          `  Then check it: \`${FB} script <run> ${key}${itemized ? '.<n>' : ''}.${v.name} ${v.name} ${path}\` must end with \`SCRIPT OK ${key}${itemized ? '.<n>' : ''}.${v.name}\`; fix the file and run it again until it does.`,
          O.ent('artifact', art.name, 'validator'),
        );
    }
    w.blank(c);
    w.add('Create missing folders. Write only these files and the code your task asks for.', c);
    if (wt) w.add('Commit your code change on your branch before you report (`.work/` is not committed; `fb.sh put` is how run files reach the run).', O.ent('agent', s.agent, 'workspace'));
  }

  if (s.doneWhen?.length) {
    w.blank(c);
    w.add('## Done when', c);
    w.blank(c);
    for (const d of s.doneWhen) {
      const by = d.judgedBy ? ` (judged afterwards by ${judgeWords(m, wf, d.judgedBy)})` : '';
      w.add(`- ${endDot(oneLine(m.prose(d.text).text)).replace(/\.$/, '')}${by}.`, so('doneWhen'));
    }
  }

  const live = m.liveWith(wf, s.id);
  const peers = m.peersOf(wf, s.id).filter((p) => live.includes(p));
  const sends = m.messagesFrom(wf, s.id);
  const gets = m.messagesTo(wf, s.id);
  if (peers.length || sends.length || gets.length) {
    w.blank(c);
    w.add('## Messages', c);
    w.blank(c);
    for (const x of sends) {
      const t = g.byId.get(x.to.step)!;
      const raw = m.outPaths(wf, s.id, x.from.port!)[0]!.path;
      const note = forAgent(raw);
      const rel = relRun(raw);
      const write = wt && rel ? `write your note to \`${note}\` in your worktree, copy it with \`${FB} put <run> ${forAgent(rel)} < ${note}\`` : `write your note to \`${note}\``;
      const post = `\`${FB} post <run> ${me} ${t.id} "${note}"\``;
      const mode = m.messageMode(wf, x);
      const text =
        mode === 'live'
          ? `- To "${t.name}": ${write}, run ${post}, then send it with SendMessage to the "${t.name}" name${m.itemized(wf, t.id) ? 's' : ''} on the \`Talk to:\` line of your prompt. This is best effort: "${t.name}" runs at the same time as you and may already have finished. If no answer comes, carry on with your best reading and say so in your output.`
          : mode === 'forward'
            ? `- To "${t.name}" (it starts after you finish): ${write}, then run ${post}. "${t.name}" reads it when it starts${m.itemized(wf, t.id) ? ' (every instance does)' : ''}; no answer comes back.`
            : `- To "${t.name}": ${write}, then run ${post}. "${t.name}" ran before you, so it may never read the note: say the same in your own output.`;
      w.add(text, O.conn(wf, x.id));
    }
    for (const x of gets) {
      const f = g.byId.get(x.from.step)!;
      const inbox = `\`${FB} inbox <run> ${s.id}\``;
      const readNote = wt
        ? ' Each note names a run file: read it at the path `' + FB + ' path <run> <relpath>` prints, where `<relpath>` is the part of the name after `.work/runs/<run>/`.'
        : ' Each note names a file: read it.';
      w.add(
        m.messageMode(wf, x) === 'live'
          ? `- "${f.name}" may send you notes while you work (it runs at the same time; its names are on the \`Talk to:\` line of your prompt). Before you report, run ${inbox} and answer every note with SendMessage to its sender.${readNote}`
          : `- "${f.name}" leaves notes for you in the run channel. Before you start, run ${inbox} and read every note it lists.${readNote}`,
        O.conn(wf, x.id),
      );
    }
    for (const p of peers) {
      const t = g.byId.get(p)!;
      w.add(`- "${t.name}" is your peer and runs at the same time: talk to it directly with SendMessage to its name on the \`Talk to:\` line of your prompt when your work touches its work.`, so('peers'));
    }
  }

  if (s.kind === 'agent' && g.succ.get(s.id)!.some((x) => x.kind === 'dispatch')) dispatchLines(m, w, info, s);

  const checked = m.rulesForStep(s).filter((r) => r.check && m.scripts.has(r.check));
  const stepRules = (s.rules ?? []).map((r) => m.rules.get(r)).filter((r) => r !== undefined && !m.rulesForAgent(s.agent).includes(r));
  if (stepRules.length || checked.length) {
    w.blank(c);
    w.add('## Rules for this job', c);
    w.blank(c);
    for (const r of stepRules) w.add(`- ${oneLine(m.prose(r!.text).text)} (rule ${r!.name})`, O.ent('rule', r!.name, 'text'));
    for (const r of checked) {
      const sc = m.scripts.get(r.check!)!;
      const k = `${key}${itemized ? '.<n>' : ''}.${r.name}`;
      w.add(`- Before you report, prove rule ${r.name}: \`${FB} script <run> ${k} ${sc.name}\` must end with \`SCRIPT OK ${k}\`. If it fails, fix the cause and run it again.`, O.ent('rule', r.name, 'check'));
    }
  }

  w.blank(c);
  w.add('## If something is unclear', c);
  w.blank(c);
  if (s.canAskHuman)
    w.add(`If you need the user to decide or confirm something, end with \`REPORT ${me} ASK <one question>\`. You get the answer by message and carry on; ask one question at a time.`, so('canAskHuman'));
  else
    w.add('You cannot ask the user. Take the smallest safe reading, say which in your output, and carry on; report BLOCKED only when you cannot do the job at all.', so('canAskHuman'));
  w.add(
    `If your prompt has a line \`Retry <k>/<max> · loop <loop>\`, an earlier try was sent back. First run \`${FB} feedback <run> <loop>\`: it prints why (a reviewer's words, or a failed check's report). Fix what it names and keep what already worked.`,
    c,
  );

  w.blank(c);
  w.add('## Report', c);
  w.blank(c);
  w.add('End your reply with exactly one of these lines, and nothing after it:', c);
  if (wt)
    w.add(`- \`REPORT ${me} DONE branch=<branch>\`: every file above is written, your change is committed and the done-when holds as far as you can tell. \`<branch>\` is your worktree's branch: \`${BRANCH_CMD}\` prints it.`, O.ent('agent', s.agent, 'workspace'));
  else w.add(`- \`REPORT ${me} DONE\`: every file above is written and the done-when holds as far as you can tell.`, c);
  if (s.canAskHuman) w.add(`- \`REPORT ${me} ASK <one question>\`: you need the user's answer to go on.`, so('canAskHuman'));
  w.add(`- \`REPORT ${me} BLOCKED <one sentence: what stops you>\``, c);
  return entryOf(`payload/flowbench/jobs/${wf}/${s.id}.md`, w);
}
