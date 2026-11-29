/**
 * The Claude panel's conversation, kept apart from the workflow store (it is not part of the
 * document and never undone). `send` runs a turn: every `doc` event lands on the canvas through
 * `applyAgent`, so one Undo takes back the whole turn.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { currentWorkflow, editor, type EditorState } from '../store/editor';
import { runTurn as defaultRunTurn, type StudioEvent, type TurnRequest } from './client';
import type { Attachment } from './attach';

export interface ToolLine {
  id: string;
  name: string;
  ok: boolean;
  text: string;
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
  /** What the turn cost, as the Agent SDK reports it. */
  costUsd?: number;
  running?: boolean;
}

export interface ChatState {
  open: boolean;
  available: boolean | null;
  readDirs: string[];
  messages: ChatMessage[];
  sessionId?: string;
  running: boolean;
  setOpen: (v: boolean) => void;
  setAvailable: (v: boolean, readDirs?: string[]) => void;
  send: (text: string, attachments?: Attachment[]) => Promise<void>;
  stop: () => void;
  reset: () => void;
}

const OPEN_KEY = 'flowbench.claude';

/** A short line for a tool call: what it did, or why it was refused. */
export function toolText(e: Extract<StudioEvent, { type: 'tool' }>): string {
  const label = e.name.replace(/_/g, ' ');
  if (!e.ok) return `${label}: ${e.error ?? 'refused'}`;
  const checks = e.valid === undefined ? '' : e.valid ? (e.warnings ? ` · valid, ${e.warnings} warning${e.warnings > 1 ? 's' : ''}` : ' · valid') : ` · ${e.errors} error${e.errors === 1 ? '' : 's'} left`;
  return `${e.did ?? label}${checks}`;
}

export function createChat(opts: { editorApi?: () => StoreApi<EditorState>; runTurn?: typeof defaultRunTurn } = {}): StoreApi<ChatState> {
  const ed = opts.editorApi ?? editor;
  const run = opts.runTurn ?? defaultRunTurn;
  let n = 0;
  let turns = 0;
  let abort: AbortController | undefined;
  const readOpen = () => {
    try {
      return localStorage.getItem(OPEN_KEY) === 'open';
    } catch {
      return false;
    }
  };
  return createStore<ChatState>()((set, get) => {
    const patchLast = (fn: (m: ChatMessage) => ChatMessage) =>
      set((s) => ({ messages: s.messages.map((m, i) => (i === s.messages.length - 1 ? fn(m) : m)) }));
    return {
      open: typeof localStorage === 'undefined' ? false : readOpen(),
      available: null,
      readDirs: [],
      messages: [],
      running: false,
      setOpen: (open) => {
        try {
          localStorage.setItem(OPEN_KEY, open ? 'open' : 'closed');
        } catch {
          /* a preference */
        }
        set({ open });
      },
      setAvailable: (available, readDirs = []) => set({ available, readDirs }),
      stop: () => abort?.abort(),
      reset: () => {
        abort?.abort();
        set({ messages: [], sessionId: undefined, running: false });
      },
      send: async (text, attachments = []) => {
        const msg = text.trim();
        if (!msg || get().running) return;
        const st = ed().getState();
        const turn = `${Date.now()}-${++turns}`;
        const sel = st.ui.selection;
        const req: TurnRequest = {
          message: msg,
          doc: st.doc,
          ...(get().sessionId ? { sessionId: get().sessionId } : {}),
          context: { workflow: currentWorkflow(st), selection: sel },
          ...(attachments.length ? { attachments } : {}),
        };
        set((s) => ({
          running: true,
          messages: [...s.messages, { id: ++n, role: 'you', text: msg, tools: [], ...(attachments.length ? { files: attachments.map((a) => a.name) } : {}) }, { id: ++n, role: 'claude', text: '', tools: [], running: true }],
        }));
        abort = new AbortController();
        const onEvent = (e: StudioEvent) => {
          if (e.type === 'session') set({ sessionId: e.id });
          else if (e.type === 'text') patchLast((m) => ({ ...m, text: m.text + e.text }));
          else if (e.type === 'tool') patchLast((m) => ({ ...m, tools: [...m.tools, { id: e.id, name: e.name, ok: e.ok, text: toolText(e) }] }));
          else if (e.type === 'doc') {
            ed().getState().applyAgent(e.doc, turn);
            patchLast((m) => ({ ...m, changed: true }));
          } else if (e.type === 'done') patchLast((m) => ({ ...m, running: false, ...(e.costUsd !== undefined ? { costUsd: e.costUsd } : {}), ...(e.ok ? {} : { error: e.error ?? 'Claude stopped.' }) }));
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
        }
      },
    };
  });
}

let chat: StoreApi<ChatState> | undefined;
export function chatStore(): StoreApi<ChatState> {
  chat ??= createChat();
  return chat;
}
export function useChat<T>(selector: (s: ChatState) => T): T {
  return useStore(chatStore(), selector);
}
