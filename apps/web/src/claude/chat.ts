/**
 * The Assistant's conversation, kept apart from the workflow store (it is not part of the
 * document and never undone). The agent may change the workflow only after the person presses
 * Edit (draft.tsx): the turn is sent with mode "edit" and every `doc` event lands in the draft
 * through `applyAgent`, so one Undo takes back the whole turn. Without Edit it is read-only.
 *
 * Chats are saved per workflow (keyed by harness name) on the local server, mirrored to
 * localStorage, and restored on load, so a reload of the editor (a Vite full reload when files
 * in the workspace change, a git pull, closing the tab) keeps the conversation, and the next
 * message resumes the same agent session (when the agent, model and instructions are unchanged). The store itself also survives hot updates.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { currentWorkflow, editor, type EditorState } from '../store/editor';
import { answerPermission as defaultAnswer, runTurn as defaultRunTurn, type PermissionOptionView, type SessionKey, type StudioEvent, type TurnRequest } from './client';
import { chatBackend, type ChatBackend, type ChatMeta, type SavedChat } from './saved';
import type { Attachment } from './attach';

export type ToolKind = 'edit' | 'look' | 'read';

export interface ToolLine {
  id: string;
  name: string;
  ok: boolean;
  text: string;
  kind?: ToolKind;
  /** Errors left after this call (edits and checks). */
  errors?: number;
}

export interface ChatMessage {
  id: number;
  role: 'you' | 'claude';
  text: string;
  /** Names of the files sent with this message. */
  files?: string[];
  tools: ToolLine[];
  error?: string;
  /** The turn changed the workflow (offer Undo). */
  changed?: boolean;
  /** What the turn cost, when the agent reports it. */
  costUsd?: number;
  /** A question from the agent before it runs a tool. */
  /** kind "edit-mode": locked, and the agent wants to change the workflow (open edit mode?). */
  /** kind "read": a read outside the open folders; `detail` = the path, `folder` = what "always" opens. */
  permission?: { id: string; title: string; kind?: string; options: PermissionOptionView[]; detail?: string; folder?: string; answer?: string };
  /** Short notes from the agent or the server (a refused read, a compaction). */
  notices?: string[];
  running?: boolean;
}

export interface ChatState {
  open: boolean;
  /** Claude-only layout: the panel takes the whole screen right of the sidebar. */
  full: boolean;
  available: boolean | null;
  readDirs: string[];
  messages: ChatMessage[];
  sessionId?: string;
  /** What the agent session was opened with (the server resumes it only if this still matches). */
  session?: SessionKey;
  /** The agent the panel runs, from the settings page. */
  agentName?: string;
  /** The saved chat this is (created on the first message). */
  chatId?: string;
  /** The workflow key it is saved under (harness name). */
  chatKey?: string;
  createdAt?: number;
  /** Older chats of this workflow, newest first. */
  history: ChatMeta[];
  running: boolean;
  setOpen: (v: boolean) => void;
  setFull: (v: boolean) => void;
  setAvailable: (v: boolean, readDirs?: string[], agentName?: string) => void;
  /** Answer the agent's question (undefined = cancel). */
  answer: (id: string, optionId: string | undefined) => Promise<void>;
  /** Load the saved chat of the open workflow (on start, and when another workflow opens). */
  restore: () => Promise<void>;
  openChat: (id: string) => Promise<void>;
  send: (text: string, attachments?: Attachment[]) => Promise<void>;
  stop: () => void;
  /** New chat: forget the conversation (it stays in the history). */
  reset: () => Promise<void>;
}

const OPEN_KEY = 'flowbench.claude';
const FULL_KEY = 'flowbench.claude.full';

const READS = new Set(['Read', 'Glob', 'Grep']);
const LOOKS = new Set(['describe', 'validate', 'list_library', 'list_examples', 'get_example', 'get_schema', 'compile_preview', 'explain_rule', 'diff']);
export const toolKind = (name: string, acpKind?: string): ToolKind =>
  READS.has(name) || acpKind === 'read' || acpKind === 'search' ? 'read' : LOOKS.has(name) || (acpKind !== undefined && acpKind !== 'edit') ? 'look' : 'edit';

/** A short line for a tool call: what it did, or why it was refused. */
export function toolText(e: Extract<StudioEvent, { type: 'tool' }>): string {
  const label = e.name.replace(/_/g, ' ');
  if (!e.ok) return `${label}: ${e.error ?? 'refused'}`;
  const checks = e.valid === undefined ? '' : e.valid ? (e.warnings ? ` · valid, ${e.warnings} warning${e.warnings > 1 ? 's' : ''}` : ' · valid') : ` · ${e.errors} error${e.errors === 1 ? '' : 's'} left`;
  return `${e.did ?? label}${checks}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line for all of a turn's tool calls, e.g. "✎ 14 edits · 2 reads · 0 errors left". */
export function toolSummary(tools: ToolLine[]): string {
  const edits = tools.filter((t) => t.ok && (t.kind ?? toolKind(t.name)) === 'edit').length;
  const reads = tools.filter((t) => t.ok && (t.kind ?? toolKind(t.name)) === 'read').length;
  const looks = tools.filter((t) => t.ok && (t.kind ?? toolKind(t.name)) === 'look').length;
  const refused = tools.filter((t) => !t.ok).length;
  const lastChecked = [...tools].reverse().find((t) => t.ok && t.errors !== undefined);
  const parts = [
    edits ? `✎ ${plural(edits, 'edit')}` : '',
    reads ? plural(reads, 'read') : '',
    looks && !edits ? plural(looks, 'check') : '',
    refused ? plural(refused, 'refused call') : '',
    lastChecked ? (lastChecked.errors ? `${plural(lastChecked.errors, 'error')} left` : '0 errors left') : '',
  ].filter(Boolean);
  return parts.join(' · ') || plural(tools.length, 'tool call');
}

const pref = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const setPref = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* a preference */
  }
};

const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const titleOf = (messages: ChatMessage[]) => (messages.find((m) => m.role === 'you')?.text ?? 'New chat').replace(/\s+/g, ' ').slice(0, 80);
/** The key a workflow's chats are saved under: its harness name. */
export const keyOf = (s: Pick<EditorState, 'doc'>): string => s.doc.harness?.name || 'workflow';

export function createChat(opts: { editorApi?: () => StoreApi<EditorState>; runTurn?: typeof defaultRunTurn; backend?: ChatBackend; answerPermission?: typeof defaultAnswer } = {}): StoreApi<ChatState> {
  const answerFn = opts.answerPermission ?? defaultAnswer;
  const ed = opts.editorApi ?? editor;
  const run = opts.runTurn ?? defaultRunTurn;
  const backend = opts.backend ?? chatBackend();
  let n = 0;
  let turns = 0;
  let abort: AbortController | undefined;

  return createStore<ChatState>()((set, get) => {
    const patchLast = (fn: (m: ChatMessage) => ChatMessage) =>
      set((s) => ({ messages: s.messages.map((m, i) => (i === s.messages.length - 1 ? fn(m) : m)) }));

    /** Save the conversation (not while a message is half streamed, unless `force`). */
    const save = async () => {
      const s = get();
      if (!s.messages.length || !s.chatId) return;
      const key = keyOf(ed().getState());
      const chat: SavedChat = {
        id: s.chatId,
        title: titleOf(s.messages),
        ...(s.sessionId ? { sessionId: s.sessionId } : {}),
        ...(s.session ? { session: s.session } : {}),
        createdAt: s.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        messages: s.messages.map((m) => ({ ...m, running: false, ...(m.permission && !m.permission.answer ? { permission: { ...m.permission, answer: '(not answered)' } } : {}) })),
      };
      const previous = s.chatKey && s.chatKey !== key ? s.chatKey : undefined;
      set({ chatKey: key });
      await backend.save(key, chat, previous);
      const list = await backend.load(key).then((r) => r.list).catch(() => get().history);
      set({ history: list });
    };

    const adopt = (c: SavedChat | null, history: ChatMeta[], key: string) => {
      const messages = (c?.messages ?? []) as ChatMessage[];
      n = Math.max(0, ...messages.map((m) => m.id));
      set({
        messages,
        sessionId: c?.sessionId,
        session: c?.session,
        chatId: c?.id,
        chatKey: key,
        createdAt: c?.createdAt,
        history,
      });
    };

    return {
      open: pref(OPEN_KEY) === 'open',
      full: pref(FULL_KEY) === 'full',
      available: null,
      readDirs: [],
      messages: [],
      history: [],
      running: false,
      setOpen: (open) => {
        setPref(OPEN_KEY, open ? 'open' : 'closed');
        set({ open });
      },
      setFull: (full) => {
        setPref(FULL_KEY, full ? 'full' : 'side');
        set({ full });
      },
      setAvailable: (available, readDirs = [], agentName) => set({ available, readDirs, ...(agentName ? { agentName } : {}) }),
      answer: async (id, optionId) => {
        // Opening edit mode from the answer: the draft opens first, so the edits that follow land in it.
        const asked = get().messages.find((m) => m.permission?.id === id)?.permission;
        if (asked?.kind === 'edit-mode' && optionId === 'open' && !ed().getState().draft) ed().getState().startDraft();
        set((s) => ({ messages: s.messages.map((m) => (m.permission?.id === id ? { ...m, permission: { ...m.permission, answer: optionId ?? '(cancelled)' } } : m)) }));
        await answerFn(id, optionId).catch(() => undefined);
      },
      restore: async () => {
        if (get().running) return;
        const key = keyOf(ed().getState());
        const r = await backend.load(key);
        if (get().running) return;
        adopt(r.current, r.list, key);
      },
      openChat: async (id) => {
        if (get().running) return;
        const key = keyOf(ed().getState());
        const c = await backend.get(key, id);
        if (!c) return;
        await backend.setCurrent(key, id);
        adopt(c, get().history, key);
      },
      stop: () => abort?.abort(),
      reset: async () => {
        abort?.abort();
        const key = keyOf(ed().getState());
        set({ messages: [], sessionId: undefined, session: undefined, chatId: undefined, createdAt: undefined, running: false });
        await backend.setCurrent(key, null).catch(() => undefined);
      },
      send: async (text, attachments = []) => {
        const msg = text.trim();
        if (!msg || get().running) return;
        const st = ed().getState();
        const turn = `${Date.now()}-${++turns}`;
        const sel = st.ui.selection;
        if (!get().chatId) set({ chatId: newId(), createdAt: Date.now() });
        const req: TurnRequest = {
          message: msg,
          doc: st.doc,
          mode: st.draft ? 'edit' : 'ask',
          ...(get().sessionId && get().session ? { resume: { sessionId: get().sessionId!, key: get().session! } } : {}),
          context: { workflow: currentWorkflow(st), selection: sel },
          ...(attachments.length ? { attachments } : {}),
        };
        set((s) => ({
          running: true,
          messages: [
            ...s.messages,
            { id: ++n, role: 'you', text: msg, tools: [], ...(attachments.length ? { files: attachments.map((a) => a.name) } : {}) },
            { id: ++n, role: 'claude', text: '', tools: [], running: true },
          ],
        }));
        void save().catch(() => undefined);
        abort = new AbortController();
        const onEvent = (e: StudioEvent) => {
          if (e.type === 'session') {
            set({ sessionId: e.id, session: { agent: e.agent, ...(e.model ? { model: e.model } : {}), cwd: e.cwd, instructions: e.instructions } });
            void save().catch(() => undefined);
          } else if (e.type === 'text') patchLast((m) => ({ ...m, text: m.text + e.text }));
          else if (e.type === 'tool')
            patchLast((m) => ({
              ...m,
              tools: [...m.tools, { id: e.id, name: e.name, ok: e.ok, text: toolText(e), kind: toolKind(e.name, e.kind), ...(e.errors !== undefined ? { errors: e.errors } : e.valid ? { errors: 0 } : {}) }],
            }));
          else if (e.type === 'doc') {
            ed().getState().applyAgent(e.doc, turn);
            patchLast((m) => ({ ...m, changed: true }));
          } else if (e.type === 'permission') patchLast((m) => ({ ...m, permission: { id: e.id, title: e.title, ...(e.kind ? { kind: e.kind } : {}), options: e.options, ...(e.detail ? { detail: e.detail } : {}), ...(e.folder ? { folder: e.folder } : {}) } }));
          else if (e.type === 'permission-done') patchLast((m) => (m.permission?.id === e.id && !m.permission.answer ? { ...m, permission: { ...m.permission, answer: e.optionId ?? '(cancelled)' } } : m));
          else if (e.type === 'usage') {
            if (e.costUsd !== undefined) patchLast((m) => ({ ...m, costUsd: e.costUsd }));
          } else if (e.type === 'notice') patchLast((m) => ({ ...m, notices: [...(m.notices ?? []), e.text] }));
          else if (e.type === 'done') patchLast((m) => ({ ...m, running: false, ...(e.costUsd !== undefined ? { costUsd: e.costUsd } : {}), ...(e.ok ? {} : { error: e.error ?? 'The assistant stopped.' }) }));
        };
        try {
          await run(req, onEvent, abort.signal);
        } catch (e) {
          const aborted = abort.signal.aborted;
          patchLast((m) => ({ ...m, error: aborted ? 'Stopped.' : (e as Error).message }));
        } finally {
          patchLast((m) => ({ ...m, running: false, text: m.text.trim() }));
          set({ running: false });
          abort = undefined;
          await save().catch(() => undefined);
        }
      },
    };
  });
}

// One store for the app. Kept across hot updates of this module, so editing code while the
// dev server runs does not wipe the conversation.
const hot = import.meta.hot;
let chat: StoreApi<ChatState> | undefined = hot?.data?.chat as StoreApi<ChatState> | undefined;
if (hot) hot.dispose((data: { chat?: StoreApi<ChatState> }) => {
  data.chat = chat;
});
export function chatStore(): StoreApi<ChatState> {
  chat ??= createChat();
  return chat;
}
export function useChat<T>(selector: (s: ChatState) => T): T {
  return useStore(chatStore(), selector);
}
