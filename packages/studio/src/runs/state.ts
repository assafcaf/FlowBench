/**
 * A run's state in TypeScript (docs/fb-sh-contract.md): the run folder `.work/runs/<id>/` in the
 * repo's main checkout, with the same files, the same format and the same output lines as fb.sh's
 * state commands, so fb.sh (which agents and terminals still call) and the app read and write one
 * state. The app calls this in-process instead of starting bash for every state move.
 *
 * Every call on a run holds that run's in-process lock, so two moves of one run never interleave;
 * every whole-file write goes to a temp file first and is renamed into place, so a reader (fb.sh,
 * the run page) never sees half a file. log.md is appended to, as fb.sh does.
 *
 * Covered: state, step, log, halt, wait, gate, attempt, feedback, next-path, reset-loop, abandon,
 * put, path, gather. Everything else (run-start, preflight, check, script, commit, integrate,
 * dispatch, config…) stays fb.sh's: it needs git, the lock or a shell.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mainCheckout } from './engine.js';
import type { FbResult } from './fb.js';

/** The fb.sh commands this module answers in-process. */
export const STATE_VERBS: ReadonlySet<string> = new Set(['state', 'step', 'log', 'halt', 'wait', 'gate', 'attempt', 'feedback', 'next-path', 'reset-loop', 'abandon', 'put', 'path', 'gather']);

/** A failed call, as fb.sh's `die`: exit 2 and `fb.sh: <message>` on stderr. */
class Die extends Error {}
const die = (msg: string): never => {
  throw new Die(msg);
};

/** UTC to the second, the clock of log.md. */
export const stamp = (d = new Date()): string => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export const validKey = (k: string): boolean => !!k && !k.startsWith('.') && !k.includes('..') && !/[/\\]/.test(k) && /^[A-Za-z0-9._-]+$/.test(k);
const needKey = (k: string): void => {
  if (!validKey(k)) die(`"${k}" is not a valid key: use letters, digits, '.', '-' and '_' only.`);
};

const readOr = (p: string): string | undefined => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
};
/** The first line of a file ('' when it is not there). */
const firstLine = (p: string): string => (readOr(p) ?? '').split('\n')[0]!;
/** `name=value` from a key=value file (last one wins; CRs, comments, quotes as fb.sh's env_value). */
export function envValue(p: string, name: string): string | undefined {
  const text = readOr(p);
  if (text === undefined) return undefined;
  let v: string | undefined;
  for (const raw of text.split('\n')) {
    const l = raw.replace(/\r$/, '');
    if (/^[ \t]*#/.test(l)) continue;
    if (l.startsWith(`${name}=`)) v = l.slice(name.length + 1);
  }
  if (v !== undefined && (/^".*"$/.test(v) || /^'.*'$/.test(v))) v = v.slice(1, -1);
  return v;
}

let tmpSeq = 0;
/** Write a whole file atomically: a temp file next to it, then a rename. */
export function writeAtomic(p: string, content: string): void {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}.${++tmpSeq}`;
  try {
    writeFileSync(tmp, content);
    renameSync(tmp, p);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
/** fb.sh's write_file: one line and a newline. */
const writeLine = (p: string, v: string): void => writeAtomic(p, `${v}\n`);
const rm = (p: string): void => rmSync(p, { force: true });
const files = (dir: string, ext: string): string[] => {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(ext) && f.length > ext.length)
      .sort()
      .filter((f) => statSync(join(dir, f)).isFile());
  } catch {
    return [];
  }
};

/** fb.sh's one_line: newlines, CRs and tabs as spaces, trailing spaces dropped. */
const oneLine = (s: string): string => s.replace(/[\n\r\t]/g, ' ').replace(/ +$/, '');

/** The path relative to the run folder, or undefined for an unsafe one (fb.sh's rel_of). */
export function relOf(run: string, p: string): string | undefined {
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || p.endsWith('/')) return undefined;
  let r = p.startsWith('./') ? p.slice(2) : p;
  if (r.startsWith(`.work/runs/${run}/`)) r = r.slice(`.work/runs/${run}/`.length);
  if (!r) return undefined;
  const w = `/${r}/`;
  if (w.includes('/../') || w.includes('/./') || w.includes('//')) return undefined;
  return r;
}
const needRel = (run: string, p: string): string => relOf(run, p) ?? die(`"${p}" is not a path inside the run folder: give a relative path like spec.md or notes/x.md (no "..", not absolute).`);

/** A gate decision's effect from the manifest: yes, no, unknown (no such gate) or bad:<decisions>. */
export function gateAdvances(manifest: unknown, key: string, decision: string): string {
  const dot = key.indexOf('.');
  const wfId = dot < 0 ? key : key.slice(0, dot);
  const id = dot < 0 ? key : key.slice(dot + 1);
  type Gate = { step?: unknown; decisions?: Array<{ decision?: unknown; connection?: unknown; advances?: unknown }> };
  type Wf = { id?: unknown; loops?: Array<{ connection?: unknown }>; gates?: Gate[] };
  const wfs = ((manifest as { workflows?: Wf[] } | undefined)?.workflows ?? []).filter((w) => String(w?.id) === wfId);
  let found: { wf: Wf; gate: Gate } | undefined;
  for (const want of [id, id.replace(/\.[^.]*$/, '')]) {
    for (const wf of wfs) {
      const gate = (wf.gates ?? []).find((g) => String(g?.step) === want);
      if (gate) {
        found = { wf, gate };
        break;
      }
    }
    if (found) break;
  }
  if (!found) return 'unknown';
  const decisions = found.gate.decisions ?? [];
  const d = decisions.find((x) => String(x?.decision) === decision);
  if (!d) return `bad:${decisions.map((x) => String(x?.decision)).join(', ')}`;
  if (d.advances !== undefined) return String(d.advances) === 'true' ? 'yes' : 'no';
  return (found.wf.loops ?? []).some((l) => String(l?.connection) === String(d.connection)) ? 'no' : 'yes';
}

/** Where a call works: the run folders of the main checkout, and the caller's manifest (gate). */
export interface StateWhere {
  /** `<main checkout>/.work/runs`. */
  runs: string;
  /** The caller's `.flowbench/manifest.json`, parsed lazily. */
  manifest: () => unknown;
}

/** Checkout → its main checkout (a checkout never moves to another repo, so it is asked once). */
const mains = new Map<string, string>();

/** The state root for a checkout (its main checkout's runs) and its harness. `main`, when the
 *  caller knows it (a run's record names the repo it started in), saves asking git. */
export function whereOf(checkout: string, main0?: string): StateWhere {
  let main = main0 ?? mains.get(checkout);
  if (main === undefined) {
    try {
      main = mainCheckout(checkout);
    } catch {
      main = checkout; // not a git checkout: the folder itself, as fb.sh
    }
    // only a git answer is kept: a folder that becomes a repo later is asked again
    if (main !== checkout || existsSync(join(checkout, '.git'))) mains.set(checkout, main);
  }
  let m: unknown;
  let read = false;
  return {
    runs: join(main, '.work', 'runs'),
    manifest: () => {
      if (!read) {
        read = true;
        try {
          m = JSON.parse(readFileSync(join(checkout, '.flowbench', 'manifest.json'), 'utf8'));
        } catch {
          m = undefined;
        }
      }
      return m;
    },
  };
}

/* ─────────── the per-run lock ─────────── */

const locks = new Map<string, Promise<unknown>>();
/** Run `fn` holding the lock of the run folder `dir` (moves of one run never interleave). */
export function withRunLock<T>(dir: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = locks.get(dir) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  locks.set(dir, tail);
  void tail.then(() => {
    if (locks.get(dir) === tail) locks.delete(dir);
  });
  return next;
}

/* ─────────── the commands ─────────── */

interface Ctx {
  where: StateWhere;
  out: string[];
  /** Output printed as it is (feedback cats its file). */
  raw?: string;
  stdin?: string;
}

function runDir(c: Ctx, id: string | undefined): string {
  if (!id || !validKey(id)) die(`"${id ?? ''}" is not a valid run id.`);
  const dir = join(c.where.runs, id!);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) die(`No run "${id}" under ${c.where.runs}. Start one with: fb.sh run-start <command>`);
  return dir;
}

const appendLog = (dir: string, text: string): void => appendFileSync(join(dir, 'log.md'), `- ${stamp()} ${text}\n`);

/** fb.sh's clear_halt_wait: the halt's own wait goes (only while it is still a halt's). */
function clearHaltWait(dir: string): void {
  const h = readOr(join(dir, 'halted'));
  if (h === undefined) return;
  const k = h.split('\n')[0]!.split('\t')[0]!;
  if (k && validKey(k) && envValue(join(dir, 'waits', `${k}.wait`), 'kind') === 'halt') rm(join(dir, 'waits', `${k}.wait`));
}

/** fb.sh's write_wait: the same open wait asked again keeps its since. */
function writeWait(dir: string, key: string, kind: string, question: string, answers: string, comment: string, show: string, ask: string): void {
  const f = join(dir, 'waits', `${key}.wait`);
  const body = [`kind=${kind}`, `question=${oneLine(question).replace(/"/g, "'")}`, `answers=${oneLine(answers)}`, `comment=${oneLine(comment)}`, `show=${oneLine(show)}`, `ask=${oneLine(ask)}`];
  let since = '';
  const old = readOr(f);
  if (old !== undefined) {
    const kept = old.replace(/\n+$/, '').split('\n').filter((l) => !l.startsWith('since=')).join('\n');
    if (kept === body.join('\n')) since = envValue(f, 'since') ?? '';
  }
  writeAtomic(f, `${body.join('\n')}\nsince=${since || stamp()}\n`);
}

function state(c: Ctx, a: string[]): void {
  if (a.length < 1) die('usage: fb.sh state <run>');
  const dir = runDir(c, a[0]);
  for (const f of files(join(dir, 'steps'), '.status')) c.out.push(`STEP ${f.slice(0, -7)} ${firstLine(join(dir, 'steps', f))}`);
  for (const f of files(join(dir, 'checks'), '.status')) c.out.push(`CHECK ${f.slice(0, -7)} ${firstLine(join(dir, 'checks', f))}`);
  for (const f of files(join(dir, 'gates'), '.decision')) {
    const k = f.slice(0, -9);
    const comment = readOr(join(dir, 'gates', `${k}.comment`));
    c.out.push(comment ? `GATE ${k} ${firstLine(join(dir, 'gates', f))} "${comment.replace(/[\n\r\t]/g, ' ').replace(/ +$/, '')}"` : `GATE ${k} ${firstLine(join(dir, 'gates', f))}`);
  }
  const counts = files(join(dir, 'loops'), '.count');
  for (const f of counts) c.out.push(`LOOP ${f.slice(0, -6)} ${firstLine(join(dir, 'loops', f))}`);
  for (const f of counts) {
    const k = f.slice(0, -6);
    const n = firstLine(join(dir, 'loops', f));
    if (!n || n === '0' || /[^0-9]/.test(n)) continue;
    const mx = firstLine(join(dir, 'loops', `${k}.max`));
    const t = firstLine(join(dir, 'loops', `${k}.target`));
    if (!mx || !t) continue;
    const st = firstLine(join(dir, 'steps', `${t}.status`));
    if (st !== 'done' && st !== 'skip') c.out.push(`RETRY ${k} ${n}/${mx}`);
  }
  const h = readOr(join(dir, 'halted'));
  if (h !== undefined) {
    const l = h.split('\n')[0]!;
    const tab = l.indexOf('\t');
    const key = tab < 0 ? l : l.slice(0, tab);
    const r = tab < 0 ? '' : l.slice(tab + 1);
    c.out.push(`HALTED ${key}${r ? ` ${r}` : ''}`);
  }
  for (const f of files(join(dir, 'waits'), '.wait')) {
    let kind = '';
    let q = '';
    for (const raw of (readOr(join(dir, 'waits', f)) ?? '').split('\n')) {
      const l = raw.replace(/\r$/, '');
      if (l.startsWith('kind=')) kind = l.slice(5);
      if (l.startsWith('question=')) q = l.slice(9);
    }
    c.out.push(`WAIT ${f.slice(0, -5)} ${kind.replace(/[^A-Za-z0-9._-]/g, '')} "${q.replace(/"/g, "'")}"`);
  }
  const br = envValue(join(dir, 'run.env'), 'branch');
  if (br) c.out.push(`BRANCH ${br}`);
}

const STATUSES = new Set(['start', 'done', 'failed', 'rejected', 'blocked', 'skip']);

function step(c: Ctx, a: string[]): void {
  if (a.length < 3) die('usage: fb.sh step <run> <key> start|done|failed|rejected|blocked|skip ["note"]');
  const [run, key = '', status = '', note = ''] = a;
  const dir = runDir(c, run);
  needKey(key);
  if (!STATUSES.has(status)) die(`Unknown status "${status}": use start, done, failed, rejected, blocked or skip.`);
  writeLine(join(dir, 'steps', `${key}.status`), status);
  // a step starting again lifts its own halt (or one of its items' or its parent's); never the
  // halt of a step beside it, which keeps its card and its Retry (two copies run side by side)
  const h = readOr(join(dir, 'halted'));
  const hk = h?.split('\n')[0]!.split('\t')[0];
  if (status === 'start' && hk !== undefined && (hk === key || hk.startsWith(`${key}.`) || key.startsWith(`${hk}.`))) {
    clearHaltWait(dir);
    rm(join(dir, 'halted'));
  }
  // its own halt's card goes too, even when a later halt beside it is the run's latest
  if (status === 'start' && envValue(join(dir, 'waits', `${key}.wait`), 'kind') === 'halt') rm(join(dir, 'waits', `${key}.wait`));
  appendLog(dir, `STEP ${key} ${status}${note ? `: ${note}` : ''}`);
  c.out.push(`STEP ${key} ${status}`);
}

function log(c: Ctx, a: string[]): void {
  if (a.length < 2) die('usage: fb.sh log <run> "<note>"');
  appendLog(runDir(c, a[0]), a.slice(1).join(' '));
}

function halt(c: Ctx, a: string[]): void {
  if (a.length < 2) die('usage: fb.sh halt <run> <key> "<reason>"');
  const [run, key = '', reason = ''] = a;
  const dir = runDir(c, run);
  needKey(key);
  writeLine(join(dir, 'steps', `${key}.status`), 'blocked');
  writeAtomic(join(dir, 'halted'), `${key}\t${reason.replace(/[\n\t]/g, ' ')}\n`);
  writeWait(dir, key, 'halt', reason, 'retry,abandon', '', '', '');
  appendLog(dir, `HALTED ${key}${reason ? `: ${reason}` : ''}`);
  c.out.push(`HALTED ${key}`);
}

/** fb.sh's need_list: a comma list of decisions. */
function needList(opt: string, v: string): void {
  if (!v) die(`${opt} needs a comma list of decisions, e.g. approve,reject.`);
  const parts = v.split(',');
  if (parts.at(-1) === '') parts.pop(); // bash drops the empty field after a trailing comma
  for (const w of parts) if (!validKey(w)) die(`"${w}" in ${opt} is not a valid decision: use letters, digits, '.', '-' and '_' only.`);
  if (v.startsWith(',') || v.endsWith(',') || v.includes(',,')) die(`${opt} has an empty item: "${v}".`);
}

function wait(c: Ctx, a: string[]): void {
  const use = 'usage: fb.sh wait <run> <key> gate "<question>" --answers a,b[,...] [--comment-on a,...] [--show p,...] [--ask "<who>"]';
  if (a.length < 4) die(use);
  const [run = '', key = '', kind = '', question = ''] = a;
  const dir = runDir(c, run);
  needKey(key);
  if (kind !== 'gate') die(`"${kind}" is not a kind of wait: use gate (a halt writes its own wait). ${use}`);
  let answers = '';
  let comment = '';
  let show = '';
  let ask = '';
  const rest = a.slice(4);
  while (rest.length) {
    const o = rest.shift()!;
    const need = (msg: string): string => (rest.length ? rest.shift()! : die(msg));
    if (o === '--answers') answers = need(`--answers needs a comma list. ${use}`);
    else if (o === '--comment-on') comment = need(`--comment-on needs a comma list. ${use}`);
    else if (o === '--show') {
      const v = need(`--show needs a comma list of paths. ${use}`);
      show = show ? `${show},${v}` : v;
    } else if (o === '--ask') ask = need(`--ask needs who is asked. ${use}`);
    else die(`Unknown option "${o}" for wait. ${use}`);
  }
  if (!answers) die(`--answers is required. ${use}`);
  needList('--answers', answers);
  if (comment) {
    needList('--comment-on', comment);
    for (const x of comment.split(',').filter(Boolean)) if (!`,${answers},`.includes(`,${x},`)) die(`"${x}" in --comment-on is not one of --answers (${answers}).`);
  }
  const out: string[] = [];
  for (let p of show.split(',')) {
    if (!p) continue;
    const rel = relOf(run, p.replace(/\/$/, '')) ?? die(`"${p}" in --show is not a safe path: give a repo-relative path or one in the run folder (no "..", not absolute).`);
    if (p.startsWith('./')) p = p.slice(2);
    if (!p.startsWith(`.work/runs/${run}/`) && existsSync(join(dir, rel))) p = `.work/runs/${run}/${rel}`;
    out.push(p);
  }
  writeWait(dir, key, 'gate', question, answers, comment, out.join(','), ask);
  appendLog(dir, `WAIT ${key} gate`);
  c.out.push(`WAITING ${key}`);
}

function gate(c: Ctx, a: string[]): void {
  if (a.length < 3) die('usage: fb.sh gate <run> <key> <decision> ["comment"]');
  const [run, key = '', decision = '', comment = ''] = a;
  const dir = runDir(c, run);
  needKey(key);
  if (!validKey(decision)) die(`"${decision}" is not a valid decision.`);
  const adv = gateAdvances(c.where.manifest(), key, decision);
  if (adv.startsWith('bad:')) die(`"${decision}" is not a decision of gate ${key}: use one of ${adv.slice(4)}.`);
  const status = adv === 'no' ? 'rejected' : 'done';
  writeLine(join(dir, 'gates', `${key}.decision`), decision);
  if (comment) writeAtomic(join(dir, 'gates', `${key}.comment`), `${comment}\n`);
  else rm(join(dir, 'gates', `${key}.comment`));
  writeLine(join(dir, 'steps', `${key}.status`), status);
  rm(join(dir, 'waits', `${key}.wait`));
  appendLog(dir, `GATE ${key} ${decision}${comment ? `: ${comment}` : ''}`);
  c.out.push(`GATE ${key} ${decision}`);
}

/** fb.sh's clear_key: key K and every key under it, except the loop counter `keep`. Feedback stays. */
function clearKey(dir: string, k: string, keep: string): void {
  for (const [sub, ext] of [['steps', '.status'], ['checks', '.status'], ['loops', '.count'], ['gates', '.decision'], ['gates', '.comment']] as const) {
    for (const f of files(join(dir, sub), ext)) {
      const b = f.slice(0, -ext.length);
      if (sub === 'loops' && b === keep) continue;
      if (b === k || b.startsWith(`${k}.`)) rm(join(dir, sub, f));
    }
  }
}

function attempt(c: Ctx, a: string[]): void {
  if (a.length < 3) die('usage: fb.sh attempt <run> <loop> <max> [--feedback "<text>" | --feedback-from <relpath>] [resetkey...]');
  const [run = '', loop = '', max = ''] = a;
  const dir = runDir(c, run);
  needKey(loop);
  if (!/^[0-9]+$/.test(max)) die(`max must be a whole number, got "${max}".`);
  let feedback: string | undefined;
  const resets: string[] = [];
  const rest = a.slice(3);
  while (rest.length) {
    const o = rest.shift()!;
    if (o === '--feedback' || o === '--feedback-from') {
      if (!rest.length) die(o === '--feedback' ? '--feedback needs the text.' : '--feedback-from needs a path in the run folder.');
      if (feedback !== undefined) die('Give --feedback or --feedback-from once.');
      const v = rest.shift()!;
      if (o === '--feedback') feedback = `${v}\n`;
      else {
        const rel = needRel(run, v);
        feedback = readOr(join(dir, rel)) ?? die(`No file ${rel} in the run folder (${dir}).`);
      }
    } else if (o.startsWith('-')) die(`Unknown option "${o}" for attempt.`);
    else {
      needKey(o);
      resets.push(o);
    }
  }
  mkdirSync(join(dir, 'loops'), { recursive: true });
  if (feedback !== undefined) writeAtomic(join(dir, 'loops', `${loop}.feedback`), feedback);
  let count = Number(/^[0-9]+$/.test(firstLine(join(dir, 'loops', `${loop}.count`))) ? firstLine(join(dir, 'loops', `${loop}.count`)) : 0);
  if (count >= Number(max)) {
    appendLog(dir, `EXHAUSTED ${loop} ${max}/${max}`);
    c.out.push(`EXHAUSTED ${max}/${max}`);
    return;
  }
  count++;
  for (const k of resets) clearKey(dir, k, loop);
  writeLine(join(dir, 'loops', `${loop}.count`), String(count));
  writeLine(join(dir, 'loops', `${loop}.max`), max);
  if (resets.length) writeLine(join(dir, 'loops', `${loop}.target`), resets[0]!);
  else rm(join(dir, 'loops', `${loop}.target`));
  appendLog(dir, `ATTEMPT ${loop} ${count}/${max}${resets.length ? ` (re-runs: ${resets.join(' ')})` : ''}`);
  c.out.push(`ATTEMPT ${count}/${max}`);
}

function feedback(c: Ctx, a: string[]): void {
  if (a.length < 2) die('usage: fb.sh feedback <run> <loop>');
  const dir = runDir(c, a[0]);
  needKey(a[1]!);
  const t = readOr(join(dir, 'loops', `${a[1]}.feedback`));
  if (t !== undefined) c.raw = t;
}

function nextPath(c: Ctx, a: string[]): void {
  const use = 'usage: fb.sh next-path <run> <relpath with <attempt>> [--last]';
  if (a.length < 2) die(use);
  const [run = '', tpl0 = '', opt = ''] = a;
  const dir = runDir(c, run);
  let last = false;
  if (opt === '--last') last = true;
  else if (opt) die(`Unknown option "${opt}". ${use}`);
  if (!tpl0.includes('<attempt>') && !tpl0.includes('{attempt}')) die(`"${tpl0}" has no <attempt> to number. ${use}`);
  let tpl = tpl0.startsWith('./') ? tpl0.slice(2) : tpl0;
  if (tpl.startsWith(`.work/runs/${run}/`)) tpl = tpl.slice(`.work/runs/${run}/`.length);
  needRel(run, tpl.replace(/<attempt>|\{attempt\}/g, '1'));
  const name = tpl.replace(/[^A-Za-z0-9._-]/g, '_');
  mkdirSync(join(dir, 'seq'), { recursive: true });
  const f = join(dir, 'seq', `${name}.count`);
  const had = firstLine(f);
  let n = /^[0-9]+$/.test(had) ? Number(had) : 0;
  if (!last || n === 0) {
    n++;
    writeLine(f, String(n));
  }
  c.out.push(`NEXT .work/runs/${run}/${tpl.replace(/<attempt>|\{attempt\}/g, String(n))}`);
}

/** One halt lifted: its blocked status and its card; the run's latest-halt mark only when it is this one. */
function liftHalt(dir: string, key: string): void {
  if (firstLine(join(dir, 'steps', `${key}.status`)) === 'blocked') rm(join(dir, 'steps', `${key}.status`));
  if (envValue(join(dir, 'waits', `${key}.wait`), 'kind') === 'halt') rm(join(dir, 'waits', `${key}.wait`));
  if (readOr(join(dir, 'halted'))?.split('\n')[0]!.split('\t')[0] === key) rm(join(dir, 'halted'));
}

function resetLoop(c: Ctx, a: string[]): void {
  if (a.length < 2) die('usage: fb.sh reset-loop <run> <loop> [<halted key>]');
  const [run, loop = '', key] = a;
  const dir = runDir(c, run);
  needKey(loop);
  if (key !== undefined) needKey(key);
  rm(join(dir, 'loops', `${loop}.count`));
  const h = readOr(join(dir, 'halted'));
  // with the halt it answers: that halt only (others side by side keep theirs)
  if (key !== undefined) liftHalt(dir, key);
  else if (h !== undefined) {
    const k = h.split('\n')[0]!.split('\t')[0]!;
    if (k && validKey(k) && firstLine(join(dir, 'steps', `${k}.status`)) === 'blocked') rm(join(dir, 'steps', `${k}.status`));
    clearHaltWait(dir);
    rm(join(dir, 'halted'));
  }
  appendLog(dir, `RESET ${loop}`);
  c.out.push(`RESET ${loop}`);
}

function abandon(c: Ctx, a: string[]): void {
  if (a.length < 1) die('usage: fb.sh abandon <run> "<reason>"');
  const [run = '', reason = ''] = a;
  const dir = runDir(c, run);
  writeAtomic(join(dir, 'abandoned'), `${stamp()}\t${reason.replace(/[\n\t]/g, ' ')}\n`);
  for (const f of files(join(dir, 'waits'), '.wait')) rm(join(dir, 'waits', f));
  appendLog(dir, `ABANDONED${reason ? `: ${reason}` : ''}`);
  c.out.push(`ABANDONED ${run}`);
}

function put(c: Ctx, a: string[]): void {
  if (a.length < 2) die('usage: fb.sh put <run> <relpath> < file');
  const dir = runDir(c, a[0]);
  const rel = needRel(a[0]!, a[1]!);
  writeAtomic(join(dir, rel), c.stdin ?? '');
  c.out.push(`PUT ${rel}`);
}

function path(c: Ctx, a: string[]): void {
  if (a.length < 2) die('usage: fb.sh path <run> <relpath>');
  const dir = runDir(c, a[0]);
  c.out.push(join(dir, needRel(a[0]!, a[1]!)).split('\\').join('/'));
}

function gather(c: Ctx, a: string[]): void {
  const use = 'usage: fb.sh gather <run> <out-relpath> <key> <relpath with {n}>';
  if (a.length < 4) die(use);
  const [run = '', out0 = '', key = '', tpl0 = ''] = a;
  const dir = runDir(c, run);
  needKey(key);
  const out = needRel(run, out0.startsWith(`.work/runs/${run}/`) ? out0.slice(`.work/runs/${run}/`.length) : out0);
  if (!tpl0.includes('{n}')) die(`"${tpl0}" has no {n} for the copy number. ${use}`);
  let tpl = tpl0.startsWith('./') ? tpl0.slice(2) : tpl0;
  if (tpl.startsWith(`.work/runs/${run}/`)) tpl = tpl.slice(`.work/runs/${run}/`.length);
  needRel(run, tpl.replace(/\{n\}/g, '1'));
  const ns = new Set<number>([1]);
  for (const f of files(join(dir, 'steps'), '.status')) {
    if (!f.startsWith(`${key}.`)) continue;
    const n = f.slice(key.length + 1, -7);
    if (/^[0-9]+$/.test(n)) ns.add(Number(n));
  }
  const json = out.endsWith('.json');
  const logText = readOr(join(dir, 'log.md')) ?? '';
  let body = json ? '[\n' : '';
  let got = 0;
  let sep = '';
  for (const n of [...ns].sort((x, y) => x - y)) {
    const text = readOr(join(dir, tpl.replace(/\{n\}/g, String(n))));
    if (text === undefined) continue;
    if (json) {
      body += sep + text;
      sep = ',\n';
    } else {
      const mark = ` STEP ${key}.${n} start: `;
      const line = logText.split('\n').filter((l) => l.includes(mark)).at(-1);
      const item = line === undefined ? '' : line.slice(line.lastIndexOf(mark) + mark.length).replace(/^[-*+] +/, '').replace(/^[0-9]+[.)] +/, '');
      if (got > 0) body += '\n';
      body += `## ${item || `Item ${n}`}\n\n${text}`;
    }
    got++;
  }
  if (json) body += '\n]\n';
  writeAtomic(join(dir, out), body);
  appendLog(dir, `GATHER ${key} ${out} (${got})`);
  c.out.push(`GATHER ${key} ${out} (${got})`);
}

const COMMANDS: Record<string, (c: Ctx, a: string[]) => void> = { state, step, log, halt, wait, gate, attempt, feedback, 'next-path': nextPath, 'reset-loop': resetLoop, abandon, put, path, gather };

/**
 * One state command in-process, answered the way fb.sh answers it (stdout lines, `fb.sh: …` on
 * stderr and exit 2 on a refusal). `where` is the caller's checkout (`whereOf`), as fb.sh's cwd.
 */
export function stateCall(where: StateWhere, args: string[], stdin?: string): Promise<FbResult> {
  const [verb = '', ...rest] = args;
  const cmd = COMMANDS[verb];
  if (!cmd) return Promise.resolve({ code: 2, stdout: '', stderr: `fb.sh: unknown subcommand "${verb}"\n` });
  const id = rest[0];
  const lockKey = id && validKey(id) ? join(where.runs, id) : where.runs;
  return withRunLock(lockKey, () => {
    const c: Ctx = { where, out: [], ...(stdin !== undefined ? { stdin } : {}) };
    try {
      cmd(c, rest);
      return { code: 0, stdout: c.raw ?? c.out.map((l) => `${l}\n`).join(''), stderr: '' };
    } catch (e) {
      if (e instanceof Die) return { code: 2, stdout: c.out.map((l) => `${l}\n`).join(''), stderr: `fb.sh: ${e.message}\n` };
      return { code: 1, stdout: c.out.map((l) => `${l}\n`).join(''), stderr: `fb.sh: ${(e as Error).message}\n` };
    }
  });
}
