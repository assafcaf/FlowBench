/**
 * The transcript in a person's words (docs/runs-activity.md, "Reading a transcript"). Pure. What
 * an agent says, what you said, and the run's milestones stay in view; the tool calls between
 * them fold into one "n actions" line per stretch. The run script's calls (fb.sh step, wait,
 * gate…) read as the milestones they are ("Write spec done", "Asked the tech lead: Build this
 * spec?"), never as shell commands.
 */
import type { TranscriptLine } from './api';
import { stepKeyOf } from './activity';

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

type Steps = Array<{ key: string; name: string }>;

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

/** The milestones a command stands for (fb.sh step, wait, gate, dispatch…); none for anything else. */
export function milestonesOf(cmd: string, steps: Steps): Milestone[] {
  const out: Milestone[] = [];
  for (const words of shellParts(cmd)) {
    const c = fbCall(words);
    if (!c) continue;
    const [key = '', a, b] = c.args;
    const name = stepName(key, steps);
    switch (c.verb) {
      case 'step':
        if (a && STEP_END[a]) out.push({ text: `${name} ${STEP_WORD[a]}`, tone: STEP_END[a]! });
        break;
      case 'wait':
        if (b) out.push({ text: `Asked ${flag(c.args, '--ask') ?? 'you'}: ${b}`, tone: 'ask' });
        break;
      case 'gate':
        if (a) out.push({ text: `${name}: ${a}`, tone: /^(no|reject)/i.test(a) ? 'failed' : 'done' });
        break;
      case 'dispatch':
        if (a) out.push({ text: `Started ${a} on ${name}`, tone: 'start' });
        break;
      case 'halt':
        out.push({ text: `Stopped at ${name}${a ? `: ${a}` : ''}`, tone: 'failed' });
        break;
      case 'abandon':
        out.push({ text: `Run abandoned${key ? `: ${key}` : ''}`, tone: 'failed' });
        break;
      case 'attempt':
        out.push({ text: `Another try at ${name}${b ? `, up to ${a}` : a ? `, up to ${a}` : ''}`, tone: 'start' });
        break;
      case 'commit':
        if (key) out.push({ text: `Committed: ${key}`, tone: 'done' });
        break;
      case 'integrate':
        out.push({ text: `Merged ${c.args.join(', ')}`, tone: 'done' });
        break;
      default:
        break;
    }
  }
  return out;
}

/** A path inside an agent's own worktree, from the repo's root: ".claude/worktrees/agent-x/src/a.ts" → "src/a.ts". */
const unworktree = (s: string) => s.replace(/\\/g, '/').replace(/(?:[A-Za-z]:)?[^\s"']*?\.claude\/worktrees\/[^/\s"']+\/?/g, '').replace(/(^|\s)\.\/(?=\S)/g, '$1');

/** One tool call in short words: no "cd <worktree> &&", no worktree paths, the run script by what it does. */
export function actionOf(line: TranscriptLine): Action {
  const tool = line.tool ?? '';
  const text = line.text.trim();
  const ran = /^Ran\s+/.exec(text);
  if (ran || tool === 'Bash' || tool === 'PowerShell') {
    const cmd = ran ? text.slice(ran[0].length) : '';
    const parts = shellParts(cmd).filter((w) => w[0] !== 'cd');
    const fb = parts.map(fbCall).find(Boolean);
    if (fb) {
      const name = fb.verb === 'check' || fb.verb === 'script' ? `Ran ${fb.verb} ${fb.args[1] ?? ''}`.trim() : (QUIET[fb.verb] ?? `Ran fb.sh ${fb.verb}`);
      return { line, kind: 'run', text: name };
    }
    const rest = cmd ? unworktree(cmd.replace(/^\s*cd\s+("[^"]*"|'[^']*'|\S+)\s*&&\s*/, '')) : '';
    return { line, kind: 'run', text: rest ? `Ran ${rest}` : 'Ran a command' };
  }
  const short = unworktree(text);
  if (/^(Read|View)\b/.test(text) || tool === 'Read') return { line, kind: 'read', text: short };
  if (/^(Edit|Write|Create|Delete|Move)\b/.test(text) || /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return { line, kind: 'edit', text: short };
  if (/^(Grep|Glob|Search|Find|List)\b/.test(text) || /^(Grep|Glob|LS)$/.test(tool)) return { line, kind: 'search', text: short };
  return { line, kind: 'other', text: short };
}

/** The lines as a person reads them: words and milestones in view, each stretch of tool calls as one entry. */
export function readable(lines: TranscriptLine[], steps: Steps): Entry[] {
  const out: Entry[] = [];
  for (const line of lines) {
    if (line.kind === 'tool' && !line.opens) {
      const cmd = /^Ran\s+/.test(line.text) ? line.text.replace(/^Ran\s+/, '') : '';
      const marks = cmd ? milestonesOf(cmd, steps) : [];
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
