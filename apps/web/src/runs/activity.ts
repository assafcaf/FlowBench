/**
 * What runs inside a block, in words (docs/runs-activity.md). Pure: the selected block's
 * Activity list, the tile badge and the header facts read these.
 */
import type { CopySet, Lane, StepRow, Tally } from './api';
import { between, duration } from './words';

/** A running lane with no sign of life for this long reads "quiet 4 min" (a heartbeat, not a spinner). */
export const QUIET_MS = 2 * 60_000;

/** The lanes of one block: its own key, its items (`<key>.<n>`) and its checks (`<key>.<name>`). Nested workflows show theirs in their own block. */
export const lanesOf = (lanes: Lane[] | undefined, own: string): Lane[] => (lanes ?? []).filter((l) => l.key === own || l.key.startsWith(`${own}.`));

/** "2 failed · 128 passed · 3 skipped" (failures first, words not colours), or "128 tests" when the kinds are unknown. */
export function tallyWords(t: Tally): string {
  const parts: string[] = [];
  if (t.failed) parts.push(`${t.failed} failed`);
  if (t.passed !== undefined) parts.push(`${t.passed} passed`);
  if (t.skipped) parts.push(`${t.skipped} skipped`);
  if (!parts.length || (t.passed === undefined && !t.failed)) return `${t.done}${t.total ? ` of ${t.total}` : ''} ${t.unit}`;
  // Only failures known: say how many ran too.
  if (t.passed === undefined) parts.push(`${t.done} ${t.unit} run`);
  return t.total && t.total > t.done ? `${parts.join(' · ')} · ${t.total - t.done} to go` : parts.join(' · ');
}

/** The tile badge for a tally: "128/400" with a total, else "128 tests". */
export const tallyBadge = (t: Tally): string => (t.total ? `${t.done}/${t.total}` : `${t.done} ${t.unit}`);

/** "running 3 min", "quiet 4 min" (no sign of life lately), or how long it took. */
export function laneTime(l: Lane, now: number): { text: string; quiet?: true } {
  if (!l.startedAt) return { text: '' };
  if (l.state === 'waiting') return { text: `waiting ${between(l.seenAt ?? l.endedAt ?? l.startedAt, undefined, now)}` };
  if (l.state === 'running') {
    // Quiet only when something gives a heartbeat: no sign of life known is not silence.
    if (l.seenAt && now - Date.parse(l.seenAt) > QUIET_MS) return { text: `quiet ${duration(now - Date.parse(l.seenAt))}`, quiet: true };
    return { text: between(l.startedAt, undefined, now) };
  }
  return { text: l.endedAt ? between(l.startedAt, l.endedAt, now) : '' };
}

/** "3 running · 5 done · 1 failed" over a block's lanes (only the parts that are there). */
export function laneCounts(lanes: Lane[]): string {
  const n = (s: Lane['state']) => lanes.filter((l) => l.state === s).length;
  return [
    [n('waiting'), n('waiting') > 1 ? 'need you' : 'needs you'],
    [n('running'), 'running'],
    [n('done'), 'done'],
    [n('failed'), 'failed'],
  ]
    .filter(([k]) => k)
    .map(([k, w]) => `${k} ${w}`)
    .join(' · ');
}

/** The lane's line under its name: what it does now while running, else what it reported. */
export const laneSays = (l: Lane): string | undefined => (l.state === 'running' ? (l.now ?? l.result) : l.result);

/** Item rows of a block that no lane covers yet (not dispatched, or seen before lanes existed). */
export const uncovered = (items: StepRow[], lanes: Lane[]): StepRow[] => items.filter((r) => !lanes.some((l) => l.key === r.key));

/** The tile badge from a block's lanes: a tally, else "3 running" when several work at once. */
export function activityBadge(lanes: Lane[]): string | undefined {
  const t = [...lanes].reverse().find((l) => l.tally)?.tally;
  if (t) return tallyBadge(t);
  const running = lanes.filter((l) => l.state === 'running').length;
  return running > 1 ? `${running} running` : undefined;
}

/* ─────────── the transcript, one agent at a time ─────────── */

/** One voice in the transcript: the orchestrator ('') or an agent it started (its lane). */
export interface Voice {
  id: string;
  lane?: Lane;
  lines: number;
}

/**
 * The orchestrator first, then each agent that said or did something, in the order they started.
 * An agent that started agents stays in the list (a copy's runner, a lead), so its agents have a place.
 */
export function voicesOf(lines: Array<{ lane?: string }>, lanes: Lane[] | undefined): Voice[] {
  const count = new Map<string, number>();
  for (const l of lines) count.set(l.lane ?? '', (count.get(l.lane ?? '') ?? 0) + 1);
  // agents: a native agent's lane (a-) or one the app's engine runs (e-)
  const all = (lanes ?? []).filter((l) => l.id.startsWith('a-') || l.id.startsWith('e-'));
  const keep = new Set(all.filter((l) => count.get(l.id) || l.state === 'running' || l.state === 'waiting').map((l) => l.id));
  for (let grew = true; grew; ) {
    grew = false;
    for (const l of all) {
      if (keep.has(l.id) && l.parent && !keep.has(l.parent) && all.some((x) => x.id === l.parent)) {
        keep.add(l.parent);
        grew = true;
      }
    }
  }
  const agents = all.filter((l) => keep.has(l.id));
  // Lines of a lane no longer listed (a replaced try) stay reachable.
  const gone = [...count.keys()].filter((k) => k && !agents.some((a) => a.id === k));
  return [{ id: '', lines: count.get('') ?? 0 }, ...agents.map((lane) => ({ id: lane.id, lane, lines: count.get(lane.id) ?? 0 })), ...gone.map((id) => ({ id, lines: count.get(id)! }))];
}

/** The agents an agent started, in the order they started. */
export const kidsOf = (voices: Voice[], id: string): Voice[] => voices.filter((v) => v.lane?.parent === id);

/** An agent the list shows at the top of a step: the orchestrator started it (or the one that did is not listed). */
const isTop = (v: Voice, voices: Voice[]): boolean => !v.lane?.parent || !voices.some((x) => x.id === v.lane!.parent);

/** The voices a voice leads to, at any depth: the path down to a picked agent opens. */
export function holds(voices: Voice[], id: string, target: string): boolean {
  if (id === target) return true;
  return kidsOf(voices, id).some((k) => holds(voices, k.id, target));
}

const COPY_ID = /^\d+(?:-\d+)*$/;

/** A copy's item as the run names it ("T3 Lists can be renamed"), for its runner and its agents. */
export function copyName(l: Lane, copies: CopySet[] | undefined): string | undefined {
  if (!l.copy) return undefined;
  const wf = l.key.split('.')[0];
  for (const set of copies ?? []) {
    if (set.workflow !== wf) continue;
    for (let i = set.passes.length - 1; i >= 0; i--) {
      const c = set.passes[i]!.copies.find((x) => x.id === l.copy);
      if (c) return c.title ? `${c.label} ${c.title}` : c.label;
    }
  }
  return undefined;
}

/** The voice shown first: the one agent that is running; with several at once, their parent (the orchestrator). */
export function defaultVoice(voices: Voice[]): string {
  const running = voices.filter((v) => v.lane?.state === 'running');
  return running.length === 1 ? running[0]!.id : '';
}

/** "implementer · 2" (its item), or the agent alone. */
export const voiceName = (l: Lane): string => {
  const n = l.key.match(/\.(\d+)$/)?.[1];
  return n ? `${l.who} · ${n}` : l.who;
};

/** Agent names that say nothing (a native subagent with no type): the picker names the lane by its task instead. */
const GENERIC_WHO = new Set(['', 'agent', 'general-purpose', 'subagent', 'task']);

/** How a picker names a lane: its agent (and item), or its task when the agent's name is generic; `detail` is the other one. */
export function laneLabel(l: Lane): { name: string; detail?: string } {
  const title = l.title?.trim().split('\n')[0];
  if (GENERIC_WHO.has(l.who.trim().toLowerCase()) && title) return { name: title, detail: voiceName(l) };
  return { name: voiceName(l), ...(title ? { detail: title } : {}) };
}

/** The agents of one step in the transcript's list: its name, the agent when they all share one, its voices. */
export interface VoiceGroup {
  key: string; // the step key: "<wf>.<step>"
  name: string; // the step's name ("Implement")
  who?: string; // the one agent all its voices share
  voices: Voice[];
}

/** The step a lane works for: `<wf>.<step>` of an item or a check key; a copy's key without its copy id. */
export const stepKeyOf = (key: string): string => {
  const p = key.split('.');
  return COPY_ID.test(p[1] ?? '') ? `${p[0]}.${p[2] ?? ''}` : p.slice(0, 2).join('.');
};

/** The step a top-level agent is listed under: a copy's runner under the block that started the copies. */
function groupKeyOf(l: Lane, copies: CopySet[] | undefined): string {
  if (l.copy) {
    const set = copies?.find((s) => s.workflow === l.key.split('.')[0]);
    if (set) return set.key;
  }
  return stepKeyOf(l.key);
}

/** How the tree names an agent a followed agent started: its step in the copy ("Write it"); the header says which agent. */
export function kidName(l: Lane, steps: Array<{ key: string; name: string }>, parent?: Lane): string {
  if (parent && l.key === parent.key) return l.title ?? l.who;
  const p = l.key.split('.');
  const step = COPY_ID.test(p[1] ?? '') ? p[2] : p[1];
  const name = step ? steps.find((s) => s.key === `${p[0]}.${step}`)?.name : undefined;
  return name ?? voiceName(l);
}

/**
 * The agents grouped by the step they work for, in the order the steps started: a fan-out is one
 * group of many items, not many chips side by side. Voices with no lane (a replaced try) go last.
 */
export function voiceGroups(voices: Voice[], steps: Array<{ key: string; name: string }>, copies?: CopySet[]): VoiceGroup[] {
  const groups: VoiceGroup[] = [];
  for (const v of voices) {
    if (!v.id || !isTop(v, voices)) continue;
    const key = v.lane ? groupKeyOf(v.lane, copies) : '';
    let g = groups.find((x) => x.key === key);
    if (!g) {
      g = { key, name: key ? (steps.find((s) => s.key === key)?.name ?? key.split('.')[1]!) : 'Earlier tries', voices: [] };
      groups.push(g);
    }
    g.voices.push(v);
  }
  for (const g of groups) {
    const who = g.voices[0]?.lane?.who;
    // Copies are named by their items, not by the runner they all share.
    if (who && g.voices.every((v) => v.lane?.who === who && !v.lane.copy)) g.who = who;
  }
  return groups.sort((a, b) => Number(!a.key) - Number(!b.key));
}

/** In a busy group (4 or more), finished voices fold away behind "n done": the ones at work stay in view. */
export const FOLD_AT = 4;
export function foldDone(g: VoiceGroup, keep: string): { shown: Voice[]; folded: Voice[] } {
  if (g.voices.length < FOLD_AT) return { shown: g.voices, folded: [] };
  const done = (v: Voice) => v.lane?.state === 'done' && v.id !== keep;
  const folded = g.voices.filter(done);
  return folded.length > 1 ? { shown: g.voices.filter((v) => !done(v)), folded } : { shown: g.voices, folded: [] };
}

/* ─────────── rule proofs ─────────── */

/** An agent lane with the rule proofs it ran (`<its key>.<rule>` scripts), shown as marks on its row. */
export type ProvedLane = Lane & { proofs?: Lane[] };

/** "no-main-branch" → "no main branch": the rule a proof script checks, from the last part of its key. */
export const proofName = (l: Lane): string => (l.key.split('.').pop() ?? l.who).replace(/[-_]+/g, ' ');

/**
 * Each agent proves its rules with a script before it reports (`fb.sh script <run> <key>.<rule>`),
 * one script lane per agent and rule. Those are not work of their own: they fold into the agent's
 * row as marks. A proof that failed keeps its own row too, so it is never hidden.
 */
export function foldProofs(lanes: Lane[]): ProvedLane[] {
  const agents = new Map<string, ProvedLane>(lanes.filter((l) => l.kind === 'agent').map((l) => [l.key, { ...l }]));
  const out: ProvedLane[] = [];
  for (const l of lanes) {
    if (l.kind === 'agent') {
      out.push(agents.get(l.key)!);
      continue;
    }
    const owner = agents.get(l.key.split('.').slice(0, -1).join('.'));
    if (owner) owner.proofs = [...(owner.proofs ?? []), l];
    if (!owner || l.state === 'failed') out.push(l);
  }
  return out;
}
