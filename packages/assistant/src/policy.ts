/**
 * What the Assistant does when the agent asks before it acts (docs/assistant-spec.md AS14–AS16): the
 * profile's permissions decide, so a person is asked only what is theirs to decide. Pure: the
 * caller resolves paths (links) and keeps what the person answered.
 *
 * In order:
 * 1. A call of the gated tool server, other than its read tools, while the turn may only read: the
 *    person is asked to open edit mode (`edit-mode`); yes lets it run and the turn becomes `edit`.
 * 2. A call of an allowed tool server: it runs.
 * 3. A read or a search, when the profile has a read policy: inside the open folders it runs;
 *    elsewhere the person is asked (`read`: this time, always for its folder, or not) or it is refused.
 * 4. Anything else: the agent's own question, to the person.
 */
import type { TurnMode } from '@flowbench/contracts';
import type { Profile } from './config.js';
import type { Ask } from './turns.js';

/** The options of the questions the Assistant asks itself (their ids are the contract with clients). */
export const READ_OPTIONS = [
  { id: 'once', label: 'Allow this time', kind: 'allow_once' },
  { id: 'always', label: 'Always allow this folder', kind: 'allow_always' },
  { id: 'deny', label: 'Deny', kind: 'reject_once' },
] as const;
export const EDIT_OPTIONS = [
  { id: 'open', label: 'Open edit mode and continue', kind: 'allow_once' },
  { id: 'keep', label: 'Keep read-only', kind: 'reject_once' },
] as const;

export type Decision =
  /** Answer the agent with this option of its own (null: it offered none that fits, so cancel). */
  | { act: 'answer'; option: string | null; notice?: string }
  /** Ask the person whether to read outside the open folders; `folder` is what "always" opens. */
  | { act: 'read'; folder: string; shown: string }
  /** Ask the person to open edit mode. */
  | { act: 'edit-mode' }
  /** Ask the person the agent's own question. */
  | { act: 'ask' };

export interface Situation {
  mode: TurnMode;
  /** Folders open for reading now: the profile's, the person's grants, this turn's "once", the conversation's own. All resolved. */
  open: readonly string[];
  /** Files open for reading: paths named in the person's message, resolved. */
  files: readonly string[];
  /** The call's paths, resolved. */
  paths: readonly string[];
}

const READS = new Set(['read', 'search']);

/** Whether `p` is `dir` or inside it (both resolved; either separator). */
export function inside(p: string, dir: string): boolean {
  const norm = (x: string): string => x.replace(/\\/g, '/').replace(/\/+$/, '');
  const a = norm(p);
  const d = norm(dir);
  const fold = /^[A-Za-z]:/.test(d);
  const [x, y] = fold ? [a.toLowerCase(), d.toLowerCase()] : [a, d];
  return x === y || x.startsWith(`${y}/`) || (y === '' && x.startsWith('/'));
}

/** The option of the agent's own that means `want` (allow or reject), once before always. */
export function optionOf(q: Ask, want: 'allow' | 'reject'): string | null {
  const once = q.options.find((o) => o.kind === `${want}_once`);
  return (once ?? q.options.find((o) => o.kind?.startsWith(want) === true))?.id ?? null;
}

export function decide(p: Profile, q: Ask, s: Situation): Decision {
  if (p.gate !== undefined && q.server === p.gate.server && q.tool !== undefined && !p.gate.reads.includes(q.tool) && s.mode === 'ask') return { act: 'edit-mode' };
  if (q.server !== undefined && (p.allow.includes(q.server) || (p.gate !== undefined && q.server === p.gate.server))) {
    const option = optionOf(q, 'allow');
    if (option !== null) return { act: 'answer', option };
  }
  if (p.reads !== undefined && q.toolKind !== undefined && READS.has(q.toolKind)) {
    const outside = s.paths.filter((x) => !s.files.includes(x) && !s.open.some((d) => inside(x, d)));
    const allow = optionOf(q, 'allow');
    if (outside.length === 0 && allow !== null) return { act: 'answer', option: allow };
    const first = outside[0];
    if (first !== undefined && p.reads.ask && allow !== null) return { act: 'read', folder: first, shown: outside.join(', ') };
    return { act: 'answer', option: optionOf(q, 'reject'), notice: `Refused a read outside the open folders: ${outside.join(', ')}.` };
  }
  return { act: 'ask' };
}

/** Paths a message names (absolute paths and file:// links): the person pointed at them, so they open. At most 20. */
export function pathsInMessage(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/file:\/\/\/?([^\s"'<>|]+)|(?:^|[\s"'(])((?:[A-Za-z]:[\\/]|\/)[^\s"'<>|]+)/g)) {
    const link = m[1];
    const raw = link !== undefined ? decodeURIComponent(link.replace(/^([A-Za-z]:)/, '$1')).replace(/^(?=[^/A-Za-z])/, '/') : m[2];
    if (raw === undefined) continue;
    const p = link !== undefined && !/^[A-Za-z]:/.test(raw) && !raw.startsWith('/') ? `/${raw}` : raw;
    const clean = p.replace(/[.,;:!?)\]]+$/, '');
    if (clean.length > 1 && !out.includes(clean)) out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}
