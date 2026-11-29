/**
 * One turn of the editor's Claude panel. The browser sends the open workflow and the person's
 * message; this runs a Claude Agent SDK session whose only tools are the flowbench MCP tools,
 * pointed at an in-memory copy of that workflow. Every edit a tool makes is emitted as a `doc`
 * event right away, so the canvas redraws while Claude works.
 *
 * The session has no built-in tools (no shell, no file access), loads no user or project
 * settings, and is resumed by id on the next message so the conversation carries on.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSdkMcpServer, query, tool, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { TOOLS, callTool, type DocStore } from '@flowbench/mcp';
import type { WorkflowFile } from '@flowbench/schema';

/** The name tools are given the open workflow by; any path means the open workflow. */
export const OPEN_FILE = 'workflow.json';

/** Tools that need files on disk, which the panel does not have. */
const DISK_ONLY = new Set(['diff']);

export type StudioEvent =
  | { type: 'session'; id: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; ok: boolean; did?: string; error?: string; errors?: number; warnings?: number; valid?: boolean }
  | { type: 'doc'; doc: WorkflowFile }
  | { type: 'done'; ok: boolean; error?: string; costUsd?: number; turns?: number };

export interface TurnRequest {
  message: string;
  doc: WorkflowFile;
  /** Session to continue (from an earlier `session` event). */
  sessionId?: string;
  /** What the person is looking at, told to Claude with the message. */
  context?: { workflow?: string; selection?: { kind: 'step' | 'connection'; id: string } | null };
}

export interface TurnOptions {
  emit: (e: StudioEvent) => void;
  signal?: AbortSignal;
  /** Model id or alias; default the user's Claude Code default. */
  model?: string;
  /** For tests: a stand-in for the SDK's `query`. */
  queryFn?: typeof query;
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

export function systemPrompt(): string {
  return [
    'You are Claude, working inside the FlowBench workflow editor next to the person. They see the workflow drawn on a canvas.',
    `The open workflow is the file "${OPEN_FILE}": pass file "${OPEN_FILE}" to every flowbench tool. There are no other files and no other tools.`,
    'Every change a tool makes appears on their canvas at once, and they can undo all of this turn\'s changes with one Undo, so make the change instead of asking whether to.',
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
  return parts.length ? `[Editor: ${parts.join('; ')}.]\n\n` : '';
}

/** Build the SDK tools: every flowbench tool except the disk-only ones, over `store`. */
export function studioTools(store: DocStore, emit: (e: StudioEvent) => void) {
  let n = 0;
  return TOOLS.filter((t) => !DISK_ONLY.has(t.name)).map((t) =>
    tool(t.name, t.description, t.input, async (args) => {
      const r = callTool({ cwd: REPO_DIR, store }, t.name, args as Record<string, unknown>);
      emit({
        type: 'tool',
        id: `t${++n}`,
        name: t.name,
        ok: r.ok,
        ...(typeof r.did === 'string' ? { did: r.did } : {}),
        ...(typeof r.error === 'string' ? { error: r.error } : {}),
        ...(typeof r.errors === 'number' ? { errors: r.errors } : {}),
        ...(typeof r.warnings === 'number' ? { warnings: r.warnings } : {}),
        ...(typeof r.valid === 'boolean' ? { valid: r.valid } : {}),
      });
      return { content: [{ type: 'text' as const, text: JSON.stringify(r, null, 2) }], ...(r.ok ? {} : { isError: true }) };
    }, { annotations: { readOnlyHint: t.readOnly } }),
  );
}

export function sessionOptions(store: DocStore, emit: (e: StudioEvent) => void, o: { sessionId?: string; model?: string; abortController: AbortController }): Options {
  return {
    abortController: o.abortController,
    systemPrompt: systemPrompt(),
    tools: [],
    mcpServers: { flowbench: createSdkMcpServer({ name: 'flowbench', version: '0.1.0', tools: studioTools(store, emit) }) },
    allowedTools: ['mcp__flowbench__*'],
    permissionMode: 'dontAsk',
    settingSources: [],
    includePartialMessages: true,
    maxTurns: 60,
    cwd: REPO_DIR,
    ...(o.sessionId ? { resume: o.sessionId } : {}),
    ...(o.model ? { model: o.model } : {}),
    env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'flowbench-studio/0.1.0' },
  };
}

/** Run one turn; resolves when the session finishes it (or fails, or is aborted). */
export async function runTurn(req: TurnRequest, o: TurnOptions): Promise<void> {
  const { emit } = o;
  const store = memoryStore(req.doc, (doc) => emit({ type: 'doc', doc }));
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  o.signal?.addEventListener('abort', onAbort);
  let sentSession = false;
  try {
    const q = (o.queryFn ?? query)({
      prompt: contextLine(req) + req.message,
      options: sessionOptions(store, emit, { abortController, ...(req.sessionId ? { sessionId: req.sessionId } : {}), ...(o.model ? { model: o.model } : {}) }),
    });
    for await (const m of q as AsyncIterable<SDKMessage>) {
      if (!sentSession && 'session_id' in m && typeof m.session_id === 'string') {
        sentSession = true;
        emit({ type: 'session', id: m.session_id });
      }
      if (m.type === 'stream_event' && m.parent_tool_use_id === null) {
        const ev = m.event;
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') emit({ type: 'text', text: ev.delta.text });
        else if (ev.type === 'message_start') emit({ type: 'text', text: '\n\n' });
      } else if (m.type === 'result') {
        const ok = m.subtype === 'success' && !m.is_error;
        emit({
          type: 'done',
          ok,
          ...(ok ? {} : { error: m.subtype === 'success' ? String(m.result ?? 'Claude stopped with an error.') : `Claude stopped: ${m.subtype}.` }),
          costUsd: m.total_cost_usd,
          turns: m.num_turns,
        });
        return;
      }
    }
    emit({ type: 'done', ok: false, error: abortController.signal.aborted ? 'Stopped.' : 'The session ended without a result.' });
  } catch (e) {
    emit({ type: 'done', ok: false, error: abortController.signal.aborted ? 'Stopped.' : (e as Error).message });
  } finally {
    o.signal?.removeEventListener('abort', onAbort);
  }
}
