/**
 * The transcript in a person's words (docs/runs-activity.md, "Reading a transcript"). Pure. What
 * an agent says, what you said, and the run's milestones stay in view; the tool calls between
 * them fold into one "n actions" line per stretch. The engine's milestone lines (and, in older
 * transcripts, the run script's calls: fb.sh step, wait, gate…) read as the milestones they are ("Write spec done", "Asked the tech lead: Build this
 * spec?"), never as shell commands.
 */
import type { TranscriptLine } from './api';
import { stepKeyOf } from './activity';
import { actOf } from './present';

export type Tone = 'start' | 'done' | 'failed' | 'ask';
/** One milestone a run-script call stands for. */
export interface Milestone {
  text: string;
  tone: Tone;
}
/** One tool call, in short words, and what kind of thing it did. */
export type ActionKind = 'run' | 'read' | 'edit' | 'search' | 'other';
export interface Action {
  line: TranscriptLine;
  kind: ActionKind;
  text: string;
}
export type Entry =
  | { t: 'line'; line: TranscriptLine }
  | { t: 'event'; line: TranscriptLine; marks: Milestone[] }
  | { t: 'actions'; at: string; actions: Action[] };

type Steps = Array<{ key: string; name: string; kind?: string }>;

/** A shell command cut into its simple commands (split on && || ; | & and newlines), each as words; quotes kept together. */
export function shellParts(cmd: string): string[][] {
  const parts: string[][] = [];
  let words: string[] = [];
  let w = '';
  let has = false;
  const word = () => {
    if (has) words.push(w);
    w = '';
    has = false;
  };
  const part = () => {
    word();
    if (words.length) parts.push(words);
    words = [];
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (c === "'" || c === '"') {
      const end = cmd.indexOf(c, i + 1);
      const stop = end < 0 ? cmd.length : end;
      w += c === '"' ? cmd.slice(i + 1, stop).replace(/\\(["\\$`])/g, '$1') : cmd.slice(i + 1, stop);
      has = true;
      i = stop;
    } else if (c === '\\' && i + 1 < cmd.length) {
      w += cmd[++i];
      has = true;
    } else if (/\s/.test(c) && c !== '\n') word();
    else if (c === '\n' || c === ';' || c === '|' || c === '&') {
      part();
      if (cmd[i + 1] === c) i++;
    } else {
      w += c;
      has = true;
    }
  }
  part();
  return parts;
}

/** "Write spec", "Implement · 2" for an item, else the key itself. */
export function stepName(key: string, steps: Steps): string {
  const own = steps.find((s) => s.key === key);
  if (own) return own.name;
  const base = steps.find((s) => s.key === stepKeyOf(key));
  const n = key.slice(stepKeyOf(key).length + 1);
  return base ? (n ? `${base.name} · ${n}` : base.name) : key;
}

const STEP_END: Record<string, Milestone['tone'] | undefined> = { start: 'start', done: 'done', failed: 'failed', rejected: 'failed', blocked: 'failed', skip: 'done' };
const STEP_WORD: Record<string, string> = { start: 'started', done: 'done', failed: 'failed', rejected: 'sent back', blocked: 'blocked', skip: 'skipped' };
/** The run script's housekeeping, in words: these stay folded with the other actions. */
const QUIET: Record<string, string> = {
  state: "Read the run's state",
  log: 'Wrote to the run log',
  put: 'Saved a file to the run',
  path: 'Looked up a path in the run',
  'next-path': 'Looked up the next path',
  config: "Read the run's settings",
  inbox: 'Read the inbox',
  preflight: 'Checked the setup',
  'run-start': 'Started the run',
  'default-branch': 'Looked up the default branch',
  base: 'Looked up where the run started',
  'reset-loop': 'Reset a loop',
  feedback: 'Saved feedback',
};

/** Where a simple command calls the run script: its verb and its words after the run id. */
const fbCall = (words: string[]): { verb: string; args: string[] } | undefined => {
  const j = words.findIndex((x) => /(^|[\\/])fb\.sh$/.test(x));
  return j < 0 || !words[j + 1] ? undefined : { verb: words[j + 1]!, args: words.slice(j + 3) };
};
const flag = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/** The milestone one simple command stands for (fb.sh step, wait, gate, dispatch…), if any. */
export function milestoneOf(words: string[], steps: Steps): Milestone | undefined {
  const c = fbCall(words);
  if (!c) return undefined;
  const [key = '', a, b] = c.args;
  const name = stepName(key, steps);
  switch (c.verb) {
    case 'step':
      return a && STEP_END[a] ? { text: `${name} ${STEP_WORD[a]}`, tone: STEP_END[a]! } : undefined;
    case 'wait':
      return b ? { text: `Asked ${flag(c.args, '--ask') ?? 'you'}: ${b}`, tone: 'ask' } : undefined;
    case 'gate':
      return a ? { text: `${name}: ${a}`, tone: /^(no|reject)/i.test(a) ? 'failed' : 'done' } : undefined;
    case 'dispatch':
      return a ? { text: `Started ${a} on ${name}`, tone: 'start' } : undefined;
    case 'halt':
      return { text: `Stopped at ${name}${a ? `: ${a}` : ''}`, tone: 'failed' };
    case 'abandon':
      return { text: `Run abandoned${key ? `: ${key}` : ''}`, tone: 'failed' };
    case 'attempt':
      return { text: `Another try at ${name}${a ? `, up to ${a}` : ''}`, tone: 'start' };
    case 'commit':
      return key ? { text: `Committed: ${key}`, tone: 'done' } : undefined;
    case 'integrate':
      return { text: `Merged ${c.args.join(', ')}`, tone: 'done' };
    case 'control':
      // a run control (ADR-0060), in the words the run view gave it: who set it is in them
      return key ? { text: key, tone: 'start' } : undefined;
    default:
      return undefined;
  }
}

/** The milestones a command stands for; none for anything else. */
export function milestonesOf(cmd: string, steps: Steps): Milestone[] {
  return shellParts(cmd).flatMap((w) => milestoneOf(w, steps) ?? []);
}

/**
 * The run-script calls a line stands for, as simple commands: the engine's own `milestone` line
 * (verb, key, fields), or the commands of a `Ran …` tool line (an orchestrator's, or an engine
 * transcript from before milestone lines). None for anything else.
 */
export function callsOf(line: TranscriptLine): string[][] {
  if (line.kind === 'milestone') return line.verb ? [['fb.sh', line.verb, '', ...(line.key ? [line.key] : []), ...(line.fields ?? [])]] : [];
  if (line.kind !== 'tool' || !/^Ran\s+/.test(line.text)) return [];
  return shellParts(line.text.replace(/^Ran\s+/, ''));
}

/** The milestones a line stands for. */
export const marksOf = (line: TranscriptLine, steps: Steps): Milestone[] => callsOf(line).flatMap((w) => (milestoneOf(w, steps) ? [asRan(line, w[1], milestoneOf(w, steps)!)] : []));

/** A merge the engine could not make says so, never "Merged". */
function asRan(line: TranscriptLine, verb: string | undefined, m: Milestone): Milestone {
  return line.kind === 'milestone' && line.ok === false && verb === 'integrate' ? { ...m, text: m.text.replace(/^Merged/, 'Could not merge'), tone: 'failed' } : m;
}

/** A path inside an agent's own worktree, from the repo's root: ".claude/worktrees/agent-x/src/a.ts" → "src/a.ts". */
const unworktree = (s: string) => s.replace(/\\/g, '/').replace(/(?:[A-Za-z]:)?[^\s"']*?\.claude\/worktrees\/[^/\s"']+\/?/g, '').replace(/(^|\s)\.\/(?=\S)/g, '$1');

/** Text saved HTML-escaped by some harnesses ("&amp;&amp;"). */
const unescape = (s: string): string => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** A title in words ("Run the unit tests"), not a command: capitalized, no shell marks. */
const isPhrase = (s: string): boolean => /^[A-Z][a-z]+\s/.test(s) && !/[/\\|&;<>=$`]|\s-{1,2}\w/.test(s);

/** A command's first line, cut at a word near 100 characters; the whole of it stays the line's tooltip. */
const firstLine = (s: string): string => {
  const one = s.split(/\r?\n/).find((l) => l.trim())?.trim() ?? s;
  const more = one !== s.trim();
  if (one.length <= 100) return more ? `${one} …` : one;
  const cut = one.slice(0, 99);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 60 ? cut.lastIndexOf(' ') : 99)}…`;
};

/** The line of an error that says what went wrong: the last one naming an error, without carets, rules and fences. */
export function errorLine(err: string): string {
  const lines = err.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^[~^`\-=_*]+$/.test(l));
  return lines.filter((l) => /error|exception|failed|fatal|not found|denied|exit \d+/i.test(l)).at(-1) ?? lines.at(-1) ?? err.trim();
}

/** Titles that name no command ("Terminal", "Bash"): the call reads "Ran a command". */
const PLAIN = /^(?:terminal|bash|powershell|shell|execute|tool|command)?$/i;

/** A long absolute path to its last two parts ("…/runs/spec.md"); the whole line stays its tooltip. */
export const shortPaths = (s: string): string => s.replace(/(?:[A-Za-z]:)?\/(?:[^\s"'/]+\/){2,}([^\s"'/]+\/[^\s"'/]+)/g, '…/$1');

/** Words that are not flags or a flag's value: `--timeout 600 lint` → ["lint"]. */
const plainArgs = (args: string[]) => args.filter((w, i) => !w.startsWith('--') && !(args[i - 1]?.startsWith('--') && /^\d+$/.test(w)));

/** One tool call in short words: no "cd <worktree> &&", no worktree paths, the run script by what it does. */
export function actionOf(line: TranscriptLine): Action {
  const tool = line.tool ?? '';
  const text = line.text.trim();
  const ran = /^Ran\s+/.exec(text);
  // The protocol's own kind of act comes first (any ACP harness sends it); tool names are the fallback.
  const act = line.act ? actOf(line) : undefined;
  if (ran || act === 'run' || tool === 'Bash' || tool === 'PowerShell' || line.kind === 'milestone') {
    // Harnesses title a shell call with the command itself (in backticks or bare) or with words of their own.
    const bare = unescape(text.replace(/^`([^`]+)`$/, '$1'));
    const cmd = ran ? unescape(text.slice(ran[0].length)) : line.kind !== 'milestone' && !PLAIN.test(bare) && !isPhrase(bare) ? bare : '';
    const parts = (line.kind === 'milestone' ? callsOf(line) : shellParts(cmd)).filter((w) => w[0] !== 'cd');
    const fb = parts.map(fbCall).find(Boolean);
    if (fb) {
      const name = fb.verb === 'check' || fb.verb === 'script' ? `Ran ${fb.verb} ${plainArgs(fb.args)[0] ?? ''}`.trim() : (QUIET[fb.verb] ?? `Ran fb.sh ${fb.verb}`);
      return { line, kind: 'run', text: name };
    }
    const rest = cmd ? unworktree(cmd.replace(/^\s*cd\s+("[^"]*"|'[^']*'|\S+)\s*&&\s*/, '')) : '';
    if (rest) return { line, kind: 'run', text: `Ran ${firstLine(shortPaths(rest))}` };
    const own = line.kind === 'milestone' || PLAIN.test(text) ? '' : shortPaths(unworktree(text));
    return { line, kind: 'run', text: own || 'Ran a command' };
  }
  const short = shortPaths(unworktree(text));
  if (act === 'read' || act === 'edit' || act === 'search') return { line, kind: act, text: short };
  if (/^(Read|View)\b/.test(text) || tool === 'Read') return { line, kind: 'read', text: short };
  if (/^(Edit|Write|Create|Delete|Move)\b/.test(text) || /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return { line, kind: 'edit', text: short };
  if (/^(Grep|Glob|Search|Find|List)\b/.test(text) || /^(Grep|Glob|LS)$/.test(tool)) return { line, kind: 'search', text: short };
  return { line, kind: 'other', text: short };
}

/**
 * The calls of a stretch, with neighbours that read or change files and went through merged into one
 * row ("Read spec.md, tasks.md, plan.md"). Commands and failures keep a row each.
 */
export function groupActions(as: Action[]): Array<{ text: string; items: Action[] }> {
  const out: Array<{ text: string; items: Action[]; kind?: ActionKind }> = [];
  const target = (a: Action) => a.text.replace(/^\S+\s+/, '').split(/[\\/]/).filter(Boolean).at(-1) ?? a.text;
  for (const a of as) {
    const last = out.at(-1);
    const joins = (a.kind === 'read' || a.kind === 'edit') && a.line.ok !== false && /^\S+\s+\S/.test(a.text);
    if (joins && last?.kind === a.kind) last.items.push(a);
    else out.push({ text: a.text, items: [a], ...(joins ? { kind: a.kind } : {}) });
  }
  return out.map((g) =>
    g.items.length < 2 ? { text: g.text, items: g.items } : { text: `${g.kind === 'read' ? 'Read' : 'Changed'} ${g.items.map(target).join(', ')}`, items: g.items },
  );
}

/** The lines as a person reads them: words and milestones in view, each stretch of tool calls as one entry. */
export function readable(lines: TranscriptLine[], steps: Steps): Entry[] {
  const out: Entry[] = [];
  for (const line of lines) {
    if ((line.kind === 'tool' && !line.opens) || line.kind === 'milestone') {
      const marks = marksOf(line, steps);
      if (marks.length) {
        out.push({ t: 'event', line, marks });
        continue;
      }
      const last = out[out.length - 1];
      const a = actionOf(line);
      if (last?.t === 'actions') last.actions.push(a);
      else out.push({ t: 'actions', at: line.at, actions: [a] });
      continue;
    }
    out.push({ t: 'line', line });
  }
  return out;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** The distinct things a stretch touched ("Read a.md" and "Read a.md" are one file). */
const distinct = (as: Action[]) => new Set(as.map((a) => a.text.replace(/^\S+\s*/, ''))).size;

/** "Ran 4 commands, read 3 files, changed 2 files" for a stretch of actions. */
export function actionsWords(as: Action[]): string {
  const of = (k: ActionKind) => as.filter((a) => a.kind === k);
  const parts: string[] = [];
  if (of('edit').length) parts.push(`changed ${plural(distinct(of('edit')), 'file', 'files')}`);
  if (of('run').length) parts.push(`ran ${plural(of('run').length, 'command', 'commands')}`);
  if (of('read').length) parts.push(`read ${plural(distinct(of('read')), 'file', 'files')}`);
  if (of('search').length) parts.push(`searched ${plural(of('search').length, 'time', 'times')}`);
  if (of('other').length) parts.push(plural(of('other').length, 'other step', 'other steps'));
  const s = parts.join(', ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ─────────── the orchestrator's story, by step ─────────── */

/** A gate in the story: what was asked, the message that came with it (folded), your answer. */
export interface GateRow {
  ask: Milestone;
  at: string;
  message?: TranscriptLine;
  answer?: TranscriptLine;
  decision?: string;
}
export type StoryEntry =
  | { t: 'line'; line: TranscriptLine }
  | { t: 'event'; at: string; mark: Milestone }
  | { t: 'agents'; lines: TranscriptLine[] }
  | { t: 'gate'; gate: GateRow }
  | { t: 'actions'; at: string; actions: Action[] };
/** One step of the story: its key (none before the first step), the entries said while it ran. */
export interface Section {
  key: string;
  at?: string;
  entries: StoryEntry[];
}

/** The run script's own end markers and housekeeping: what the graph and Activity already say. */
const ENDMARK = /^\s*WORKFLOW \S+ (DONE|FAILED|BLOCKED|HALTED|ABANDONED)\b.*$/gm;
const isHousekeeping = (a: Action) => a.kind === 'run' && (Object.values(QUIET).includes(a.text) || /^Committed: /.test(a.text)) || /^Load skill\b/i.test(a.line.text);

/** "Merged a, b, c, d" → "Merged 4 branches" (the names are in the tooltip). */
const merged = (m: Milestone): Milestone => {
  const names = m.text.replace(/^Merged /, '').split(', ');
  return names.length > 1 && m.text.startsWith('Merged ') ? { ...m, text: `Merged ${names.length} branches` } : m;
};

/**
 * The orchestrator's lines as a story a person reads: one section per step it started (a header
 * ties it to the graph, so no "started"/"done" lines); a gate is one row (question, answer, its
 * message folded); housekeeping and end markers are left out; tool calls fold.
 */
export function story(lines: TranscriptLine[], steps: Steps): Section[] {
  const sections: Section[] = [{ key: '', entries: [] }];
  let sec = sections[0]!;
  let gate: GateRow | undefined;
  const push = (e: StoryEntry) => sec.entries.push(e);
  const sectionKey = (key: string) => {
    const s = steps.find((x) => x.key === key);
    return s && s.kind !== 'item' && s.kind !== 'end' ? key : undefined;
  };
  for (const line of lines) {
    if (line.kind === 'tool' && line.opens) {
      gate = undefined;
      const last = sec.entries[sec.entries.length - 1];
      if (last?.t === 'agents') last.lines.push(line);
      else push({ t: 'agents', lines: [line] });
      continue;
    }
    if (line.kind === 'tool' || line.kind === 'milestone') {
      const marks = marksOf(line, steps);
      if (!marks.length) {
        const a = actionOf(line);
        if (isHousekeeping(a) && line.ok !== false) continue;
        const last = sec.entries[sec.entries.length - 1];
        if (last?.t === 'actions') last.actions.push(a);
        else push({ t: 'actions', at: line.at, actions: [a] });
        continue;
      }
      for (const c of callsOf(line)) {
        const f = fbCall(c);
        if (!f) continue;
        const [key = '', a] = f.args;
        const m = milestoneOf(c, steps);
        if (!m) continue;
        if (f.verb === 'step') {
          const k = a === 'start' ? sectionKey(key) : undefined;
          // a gate's wait opened its section already (the engine marks the start after asking)
          if (k && k === sec.key && sec.entries.some((e) => e.t === 'gate')) continue;
          if (k) {
            sec = { key: k, at: line.at, entries: [] };
            sections.push(sec);
            gate = undefined;
          } else if (m.tone === 'failed') push({ t: 'event', at: line.at, mark: m });
          continue; // starts and ends: the header and the graph say them
        }
        if (f.verb === 'wait') {
          // A gate is its own step: its section holds the question, the answer and the message.
          const k = sectionKey(key);
          if (k && k !== sec.key) {
            sec = { key: k, at: line.at, entries: [] };
            sections.push(sec);
          }
          gate = { ask: m, at: line.at };
          push({ t: 'gate', gate });
          continue;
        }
        if (f.verb === 'gate') {
          const open = [...sec.entries].reverse().find((e): e is Extract<StoryEntry, { t: 'gate' }> => e.t === 'gate');
          if (open && !open.gate.decision) open.gate.decision = a;
          else push({ t: 'event', at: line.at, mark: m });
          gate = undefined;
          continue;
        }
        if (f.verb === 'commit' || f.verb === 'dispatch') continue; // the run's own bookkeeping; Activity shows the agents
        push({ t: 'event', at: line.at, mark: asRan(line, f.verb, f.verb === 'integrate' ? merged(m) : m) });
      }
      continue;
    }
    if (line.kind === 'text') {
      const text = line.text.replace(ENDMARK, '').trim();
      if (!text) continue;
      const l = text === line.text ? line : { ...line, text };
      // The message that comes with a gate is the gate card's: folded into the gate row.
      if (gate && !gate.answer) {
        gate.message = gate.message ? { ...gate.message, text: `${gate.message.text}\n\n${l.text}` } : l;
        continue;
      }
      push({ t: 'line', line: l });
      continue;
    }
    if (line.kind === 'you' && gate && !gate.answer) {
      gate.answer = line;
      continue;
    }
    push({ t: 'line', line });
  }
  return sections.filter((s, i) => i > 0 || s.entries.length);
}

/** A message's lede: its first paragraph (or list), and whether more follows. */
export function lede(text: string): { first: string; more: boolean } {
  const parts = text.trim().split(/\n\s*\n/);
  return { first: parts[0]!, more: parts.length > 1 };
}

/* ─────────── an agent's task, in brief ─────────── */

/**
 * An agent's task from the line it was given ("- T3: Mailbox with prompt priority, one-per-turn
 * ordered delivery, … (owns: src/hub/mailbox.js, test/mailbox.test.js)"): a short title, the
 * rest as its brief, and the files it owns.
 */
export function taskOf(line: string): { title: string; brief?: string; owns: string[]; cut?: boolean } {
  // Older records kept only the first 160 characters of a long task: the page says so, and a file
  // name cut short is no name.
  const whole = line.trim();
  const cutShort = whole.length >= 150 && whole.endsWith('…');
  let t = whole.replace(/^[-*]\s+/, '').replace(/…$/, cutShort ? '' : '…');
  const owns: string[] = [];
  const m = /\s*\((?:owns|files?):\s*([^)]*)\)?\s*$/i.exec(t);
  if (m) {
    const names = m[1]!.split(/,\s*/).map((x) => x.trim().replace(/…$/, '')).filter(Boolean);
    if (cutShort && !m[0].trim().endsWith(')')) names.pop();
    owns.push(...names);
    t = t.slice(0, m.index).trim();
  }
  const mark = cutShort ? { cut: true as const } : {};
  if (t.length <= 72 && !cutShort) return { title: t, owns };
  // The title is the first clause: up to the first comma, semicolon or " with " past a few words.
  const cut = /(,|;| with | so that | that | to (?=\w+ \w+))/.exec(t.slice(16));
  const at = cut ? 16 + cut.index : -1;
  const brief = cutShort ? `${t}…` : t;
  if (at > 0 && at <= 72) return { title: t.slice(0, at).trim(), brief, owns, ...mark };
  if (t.length <= 72) return { title: t, brief, owns, ...mark };
  const sp = t.lastIndexOf(' ', 72);
  return { title: `${t.slice(0, sp > 40 ? sp : 72)}…`, brief, owns, ...mark };
}
