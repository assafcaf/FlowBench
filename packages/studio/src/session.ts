/**
 * One turn of the editor's agent panel. The browser sends the open workflow and the person's
 * message; this runs the chosen agent over ACP (acp.ts) with the flowbench tools pointed at an
 * in-memory copy of that workflow. Every edit a tool makes is emitted as a `doc` event right
 * away, so the canvas redraws while the agent works. Agent-neutral: agents.ts holds the
 * per-agent details.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import type { DocStore } from '@flowbench/mcp';
import type { WorkflowFile } from '@flowbench/schema';
import { runAcpTurn, type AcpTurn, type SessionKey } from './acp.js';
import { agentOf, type AgentSpec } from './agents.js';
import type { StudioEvent } from './events.js';
import { bindTools } from './tools-mcp.js';

export type { StudioEvent } from './events.js';

/** The name tools are given the open workflow by; any path means the open workflow. */
export const OPEN_FILE = 'workflow.json';

/** A file the person attached in the panel: text (read in the browser) or an image (base64). */
export type Attachment =
  | { kind: 'text'; name: string; text: string }
  | { kind: 'image'; name: string; mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string };

export interface TurnRequest {
  message: string;
  doc: WorkflowFile;
  /** The session to continue and what it was opened with (from an earlier `session` event). */
  resume?: { sessionId: string; key: SessionKey };
  /** What the person is looking at, told to the agent with the message. */
  context?: { workflow?: string; selection?: { kind: 'step' | 'connection'; id: string } | null };
  attachments?: Attachment[];
  /** ask (default): the workflow is read-only, edit tools refuse. edit: the person pressed Edit,
   *  so the tools may change it (the editor keeps the changes in a draft until Update). */
  mode?: 'ask' | 'edit';
}

/** Whether the turn may change the workflow. */
export const canEdit = (req: Pick<TurnRequest, 'mode'>): boolean => req.mode === 'edit';

export interface TurnOptions {
  emit: (e: StudioEvent) => void;
  signal?: AbortSignal;
  /** The agent and model (settings page; default Claude Code with its default model). */
  agent?: AgentSpec;
  model?: string;
  /** Folders the agent may read (FLOWBENCH_READ_DIRS). Default none. */
  readDirs?: string[];
  /** Where the local server serves MCP (http://127.0.0.1:<port>/__flowbench/claude/mcp). */
  mcpBase: string;
  /** Ask the person in the panel; resolves with an optionId or undefined. */
  askPermission: (id: string) => Promise<string | undefined>;
  /** Unique per turn; prefixes permission ids. */
  turnId?: string;
  /** For tests: an in-process agent. */
  connect?: AcpTurn['connect'];
}

const REPO_DIR = fileURLToPath(new URL('../../../', import.meta.url));

function skillText(): string {
  const read = (p: string) => {
    try {
      return readFileSync(join(REPO_DIR, p), 'utf8');
    } catch {
      return '';
    }
  };
  const skill = read('skills/flowbench-author/SKILL.md').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '');
  const ref = read('skills/flowbench-author/reference.md');
  return [skill, ref].filter(Boolean).join('\n\n---\n\n');
}

/** The instructions every agent gets (as its system prompt, or with the first message). */
export function systemPrompt(readDirs: string[] = []): string {
  const reading = readDirs.length
    ? `You may read files inside these folders only (always use absolute paths): ${readDirs.join(', ')}. Use that to build a workflow from a document the person points at. Do not write files.`
    : 'You cannot read files on disk. If the person points at a file, ask them to attach it with the 📎 button (or drop it on the panel), or to restart the editor with FLOWBENCH_READ_DIRS set to its folder.';
  return [
    'You are an AI agent working inside the FlowBench workflow editor next to the person. They see the workflow drawn on a canvas.',
    `The open workflow is the file "${OPEN_FILE}": pass file "${OPEN_FILE}" to every flowbench tool; it is not on disk. Change it only through the flowbench tools.`,
    reading,
    'Files the person attaches come inside <attachment name="..."> tags in their message (HTML arrives as its text).',
    'The workflow may be locked (each message says which). Locked, answer questions as they are; when the request needs a change, call the edit tools as usual: the person is asked in the panel to open edit mode, and your call goes on if they do. If they keep it read-only, the tool refuses: then say what you would change. Never tell them to press Edit or to unlock anything yourself: the panel asks them. For a large or risky change (for example writing many new scripts that have not run anywhere) you may confirm the plan first, in your own words, without mentioning Edit; once they agree, call the tools.',
    'In edit mode your changes go to a draft they watch on the canvas and apply with Update (or throw away with Discard); their saved workflow stays as it was until then. So make the change instead of asking whether to.',
    'Ask only when the process itself is unclear (who approves, how many retries). They may have edited the workflow since your last turn: run describe before you edit.',
    'Work until validate reports valid: true when you changed the structure. Reply in a few short sentences: what you changed, and any problem left. No JSON in replies.',
    'Compiling to disk and dressing a repository are buttons in the editor, not your job.',
    '',
    '# How to author a FlowBench workflow',
    '',
    skillText(),
  ].join('\n');
}

/** The open workflow as a DocStore: reads return it, writes replace it and tell `onChange`. */
export function memoryStore(doc: WorkflowFile, onChange: (doc: WorkflowFile) => void): DocStore & { current: () => WorkflowFile } {
  let cur = doc;
  return {
    current: () => cur,
    exists: () => true,
    read: () => ({ doc: structuredClone(cur), created: false }),
    write: (_path, next) => {
      cur = structuredClone(next);
      onChange(structuredClone(cur));
    },
  };
}

export function contextLine(req: TurnRequest): string {
  const parts: string[] = [];
  if (req.context?.workflow) parts.push(`the canvas shows workflow "${req.context.workflow}"`);
  const sel = req.context?.selection;
  if (sel) parts.push(`the selected ${sel.kind === 'step' ? 'block' : 'connection'} is "${sel.id}"`);
  parts.push(canEdit(req) ? 'Edit is on: you may change the workflow (a draft until they press Update)' : 'the workflow is locked: answer questions as they are; when the request needs a change, call the edit tools anyway (never tell them to press Edit): the person is asked to open edit mode, and your call goes on if they do');
  return `[Editor: ${parts.join('; ')}.]\n\n`;
}

const escapeAttr = (s: string): string => s.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c]!);

/** The person's message as ACP content: attached texts, images (when the agent takes them), the message. */
export function userContent(req: TurnRequest, images = true): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  for (const a of req.attachments ?? []) {
    if (a.kind === 'text') blocks.push({ type: 'text', text: `<attachment name="${escapeAttr(a.name)}">\n${a.text}\n</attachment>` });
  }
  for (const a of req.attachments ?? []) {
    if (a.kind !== 'image') continue;
    if (images) {
      blocks.push({ type: 'text', text: `Attached image: ${a.name}` });
      blocks.push({ type: 'image', mimeType: a.mediaType, data: a.data });
    } else blocks.push({ type: 'text', text: `(The image ${a.name} was attached, but this agent does not take images.)` });
  }
  blocks.push({ type: 'text', text: contextLine(req) + req.message });
  return blocks;
}

/** An empty folder to run in when no folder is open for reading, so the agent sees no files. */
function emptyDir(): string {
  const d = join(tmpdir(), 'flowbench-agent-panel');
  mkdirSync(d, { recursive: true });
  return d;
}

/** Run one turn; resolves when it is done (or failed, or stopped). */
export async function runTurn(req: TurnRequest, o: TurnOptions): Promise<void> {
  const agent = o.agent ?? agentOf('claude')!;
  const readDirs = o.readDirs ?? [];
  const cwd = readDirs[0] ?? emptyDir();
  const store = memoryStore(req.doc, (doc) => o.emit({ type: 'doc', doc }));
  const editId = `${o.turnId ?? 't'}-edit`;
  const { token, release } = bindTools({
    store,
    emit: o.emit,
    cwd: REPO_DIR,
    canEdit: canEdit(req),
    // Locked and the agent wants to change something: ask the person to open edit mode, in the answer.
    askEdit: async () => {
      o.emit({ type: 'permission', id: editId, title: 'change the workflow', kind: 'edit-mode', options: [{ optionId: 'open', name: 'Open edit mode and continue', kind: 'allow_once' }, { optionId: 'keep', name: 'Keep read-only', kind: 'reject_once' }] });
      const choice = await o.askPermission(editId);
      o.emit({ type: 'permission-done', id: editId, ...(choice ? { optionId: choice } : {}) });
      return choice === 'open';
    },
  });
  try {
    await runAcpTurn({
      agent,
      ...(o.model ? { model: o.model } : {}),
      cwd,
      readDirs,
      instructions: systemPrompt(readDirs),
      prompt: userContent(req),
      ...(req.resume ? { resume: req.resume } : {}),
      mcpUrl: `${o.mcpBase}/${token}`,
      emit: o.emit,
      askPermission: o.askPermission,
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.connect ? { connect: o.connect } : {}),
      ...(o.turnId ? { turnId: o.turnId } : {}),
    });
  } finally {
    release();
  }
}
