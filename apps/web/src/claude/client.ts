/**
 * The Assistant panel's side of the Assistant service (docs/assistant-spec.md), reached through the
 * Gateway door like Ask on a run (runs/talks.ts): a chat is a conversation of the `editor` profile
 * whose ref is the open project's Registry id. The service keeps the chats, runs the agent and its
 * flowbench tools (which edit the project's Registry draft as the person); this file holds what the
 * client adds to a turn (the editor's context line, the attachments in the contract's shape) and
 * the profile's status and read grants. Pure parts are tested with a fake client.
 */
import type { AssistantClient } from '@flowbench/gateway-client';
import { Ref, type AssistantEvent, type Attachment as WireAttachment, type TurnMode } from '@flowbench/contracts';
import { assistant, value } from '../runs/talks';
import type { Attachment } from './attach';

/** The profile the editor's chats are; the Assistant's configuration says what it gets. */
export const EDITOR_PROFILE = 'editor';
/** The tool server whose calls change the project (its read-only tools are `READ_ONLY`). */
export const FLOWBENCH_SERVER = 'flowbench';
/** The flowbench tools that only look: their calls never change the draft. */
export const READ_ONLY = new Set(['describe', 'validate', 'list_library', 'list_examples', 'get_example', 'get_schema', 'compile_preview', 'explain_rule', 'diff']);

/** What the panel calls on the service (the app's client through the door; tests hand in a fake). */
export type AssistantPort = Pick<AssistantClient, 'profiles' | 'readGrants' | 'forgetReadGrant' | 'conversations' | 'create' | 'send' | 'stop' | 'answer' | 'events' | 'stream'>;

export const doorPort = (): AssistantPort => assistant();

/** A fresh idempotency key: one per press. */
export const newKey = (): string => crypto.randomUUID();

export interface ClaudeStatus {
  /** The service answers and has the editor's profile. */
  available: boolean;
  /** Folders the agent reads without asking (the profile's configuration). */
  readDirs: string[];
  /** Folders the person said the Assistant may always read (it asks before reading anywhere else). */
  allowedDirs: string[];
}

/** Whether the Assistant has the editor's profile, what it reads, and what the person allowed. */
export async function assistantStatus(port: AssistantPort = doorPort()): Promise<ClaudeStatus> {
  const [p, g] = await Promise.all([port.profiles(), port.readGrants()]);
  const editor = p.ok ? p.value.profiles.find((x) => x.name === EDITOR_PROFILE) : undefined;
  if (!editor) return { available: false, readDirs: [], allowedDirs: [] };
  return { available: true, readDirs: editor.reads?.folders ?? [], allowedDirs: g.ok ? g.value.folders : [] };
}

/** Stop letting the Assistant read a folder without asking; resolves with the folders left. */
export async function forgetReadDir(dir: string, port: AssistantPort = doorPort()): Promise<string[]> {
  return (await value(port.forgetReadGrant(newKey(), dir))).folders;
}

/** Every event of a conversation after `after`, page by page. */
export async function allEvents(port: AssistantPort, id: string, after = 0): Promise<AssistantEvent[]> {
  const out: AssistantEvent[] = [];
  let from = after;
  for (;;) {
    const page = await value(port.events(id, from, 1000));
    out.push(...page.events);
    const last = page.events[page.events.length - 1];
    if (last === undefined || last.seq >= page.last) return out;
    from = last.seq;
  }
}

/** Whether `id` can name the chat's project on the service. */
export const isRef = (id: string | undefined): id is string => id !== undefined && Ref.safeParse(id).success;

/** An attachment as the contract carries it (a file's size is the panel's own). */
export function toWire(a: Attachment): WireAttachment {
  if (a.kind === 'file') return { kind: 'file', name: a.name, data: a.data };
  return a;
}

const TRAIL = /[.,;:!?)\]}'"`>]+$/;

/** A file:// link as a path (file:///D:/a%20b/c.html → D:/a b/c.html), or undefined. */
function fileUrlPath(u: string): string | undefined {
  try {
    const p = decodeURIComponent(u.replace(/^file:\/\//i, ''));
    const drive = /^\/([A-Za-z]:[\\/].*)$/.exec(p);
    return drive ? drive[1] : p.startsWith('/') ? p : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The local paths the person names in a message: file:// links, drive paths (D:\a\b, D:/a/b) and
 * absolute POSIX paths, as written (no check that they exist). Naming a file is consent to read it.
 */
export function pathsInMessage(text: string): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => {
    if (p && !out.includes(p)) out.push(p);
  };
  for (const m of text.matchAll(/file:\/\/[^\s"'<>`]+/gi)) add(fileUrlPath(m[0].replace(TRAIL, '')));
  const rest = text.replace(/\S*file:\/\/[^\s"'<>`]+/gi, ' ');
  for (const m of rest.matchAll(/(?:^|[\s"'`(])([A-Za-z]:[\\/][^\s"'<>|`*?]*)/g)) add(m[1]?.replace(TRAIL, ''));
  for (const m of rest.matchAll(/(?:^|[\s"'`(])(\/(?:[^\s"'<>|`*?/]+\/)*[^\s"'<>|`*?/]+)/g)) {
    const p = m[1]?.replace(TRAIL, '');
    if (p && p.split('/').length > 2) add(p); // "/a/b" at least: not a lone "/x" or a fraction like 1/2
  }
  return out;
}

export interface EditorContext {
  workflow?: string;
  selection?: { kind: 'step' | 'connection'; id: string } | null;
  mode: TurnMode;
}

export const EDIT_ON = 'Edit is on: you may change the workflow (a draft until they press Update)';
export const LOCKED_WORDS = 'the workflow is locked: answer questions as they are; when the request needs a change, call the edit tools anyway (never tell them to press Edit): the person is asked to open edit mode, and your call goes on if they do';

/** What the editor tells the agent before the person's message: what the canvas shows, and whether it may change it. */
export function contextLine(message: string, c: EditorContext): string {
  const parts: string[] = [];
  if (c.workflow) parts.push(`the canvas shows workflow "${c.workflow}"`);
  if (c.selection) parts.push(`the selected ${c.selection.kind === 'step' ? 'block' : 'connection'} is "${c.selection.id}"`);
  const named = pathsInMessage(message);
  if (named.length) parts.push(`local paths named in the message: ${named.join(', ')}`);
  parts.push(c.mode === 'edit' ? EDIT_ON : LOCKED_WORDS);
  return `[Editor: ${parts.join('; ')}.]\n\n`;
}

/** The person's words of a stored message: without the context line the editor put before them. */
export const withoutContext = (text: string): string => text.replace(/^\[Editor: [\s\S]*?\.\]\n\n/, '');
