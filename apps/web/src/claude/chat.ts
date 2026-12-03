/**
 * The Assistant's conversation, kept apart from the workflow store (it is not part of the
 * document and never undone). The chat is a conversation on the Assistant service (client.ts),
 * profile `editor`, about the open project: the service keeps it, so a reload, another tab or
 * another machine finds it (History lists the project's chats, newest first).
 *
 * A turn is sent with mode "edit" while a draft is open, else "ask" (the agent asks to open edit
 * mode before it changes anything; "open" starts the draft here first). The agent's flowbench
 * tools change the project's Registry draft; when such a call ends, the draft is read again and
 * shown (store/projects.ts `showAssistantDraft`), every change of a turn as one undo step.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { AssistantEvent } from '@flowbench/contracts';
import { KEYS, readText, writeText } from '../storage';
import { currentWorkflow, editor, type EditorState } from '../store/editor';
import { projects, flushRegistry, showAssistantDraft } from '../store/projects';
import { backoff, value } from '../runs/talks';
import { allEvents, contextLine, doorPort, EDITOR_PROFILE, isRef, newKey, toWire, type AssistantPort } from './client';
import { changesDraft, Fold, type ChatMessage } from './fold';
import type { Attachment } from './attach';

export { toolKind, toolSummary, toolText, type Ask, type ChatMessage, type ToolKind, type ToolLine } from './fold';

/** One of the project's chats, for History. */
export interface ChatMeta {
  id: string;
  title: string;
  updatedAt: number;
}

export interface ChatState {
  open: boolean;
  /** Assistant-only layout: the panel takes the whole screen right of the sidebar. */
  full: boolean;
  available: boolean | null;
  readDirs: string[];
  messages: ChatMessage[];
  /** The conversation this is (made on the first message). */
  chatId?: string;
  /** The project (Registry id) the chat is about. */
  project?: string;
  /** The project's chats, newest first. */
  history: ChatMeta[];
  running: boolean;
  setOpen: (v: boolean) => void;
  setFull: (v: boolean) => void;
  setAvailable: (v: boolean, readDirs?: string[]) => void;
  /** Answer the agent's question (undefined = cancel). */
  answer: (id: string, optionId: string | undefined) => Promise<void>;
  /** Load the open project's newest chat (on start, and when another project opens). */
  restore: () => Promise<void>;
  openChat: (id: string) => Promise<void>;
  send: (text: string, attachments?: Attachment[]) => Promise<void>;
  stop: () => Promise<void>;
  /** New chat: the next message starts a new conversation (this one stays in History). */
  reset: () => void;
}

export interface ChatDeps {
  editorApi?: () => StoreApi<EditorState>;
  assistant?: AssistantPort;
  /** The open project's Registry id. */
  project?: () => string | undefined;
  /** Shows the Registry's draft after the agent changed it; true when the canvas changed. */
  showDraft?: (turn: string) => Promise<boolean>;
  /** Sends the person's changes still waiting, so the agent reads the draft they see. */
  flush?: () => Promise<void>;
  /** How long to wait before opening a dropped stream again. */
  wait?: (ms: number) => Promise<void>;
}

const OPEN_KEY = KEYS.assistantOpen;
const FULL_KEY = KEYS.assistantFull;

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** A chat's title: the start of its first message (the service would take the context line). */
export const titleOf = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 80) || 'New chat';
const metaOf = (c: { id: string; title: string; updatedAt: string }): ChatMeta => ({ id: c.id, title: c.title, updatedAt: Date.parse(c.updatedAt) });

export function createChat(opts: ChatDeps = {}): StoreApi<ChatState> {
  const ed = opts.editorApi ?? editor;
  const port = (): AssistantPort => opts.assistant ?? doorPort();
  const project = opts.project ?? (() => projects.getState().current || undefined);
  const showDraft = opts.showDraft ?? showAssistantDraft;
  const flush = opts.flush ?? flushRegistry;
  const wait = opts.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let fold = new Fold();
  let follow: AbortController | undefined;

  return createStore<ChatState>()((set, get) => {
    const show = () => set({ messages: fold.messages() });

    const refreshHistory = async (ref: string) => {
      const page = await value(port().conversations({ profile: EDITOR_PROFILE, ref, limit: 50 }));
      if (get().project === ref) set({ history: page.conversations.map(metaOf) });
    };

    /** What a live event asks of the page: edit mode opened elsewhere, a change to show. */
    const react = (e: AssistantEvent, previews: Promise<void>[], mine: Fold) => {
      if (e.type === 'mode' && e.mode === 'edit' && !ed().getState().draft) ed().getState().startDraft();
      if (e.type === 'tool' && changesDraft(e))
        previews.push(
          showDraft(e.turn).then(
            (changed) => {
              if (changed && fold === mine) {
                fold.markChanged(e.turn);
                show();
              }
            },
            () => undefined,
          ),
        );
    };

    /** Follows the conversation's events until `turn` ends (any turn, when not named). */
    const followTurn = async (id: string, turn?: string) => {
      follow?.abort();
      const ctl = new AbortController();
      follow = ctl;
      const mine = fold;
      const previews: Promise<void>[] = [];
      set({ running: true });
      const it = port().stream(id, mine.last, ctl.signal, (n) => wait(backoff(n)));
      try {
        for (let r = await it.next(); ; r = await it.next()) {
          if (fold !== mine) return;
          if (r.done === true) {
            if (!r.value.ok && !ctl.signal.aborted) {
              mine.fail(r.value.error.message);
              show();
            }
            return;
          }
          const item = r.value;
          if (item.kind === 'delta') {
            mine.delta(item.delta);
            show();
            continue;
          }
          const e = item.event;
          mine.push(e);
          show();
          react(e, previews, mine);
          if (e.type === 'turn.ended' && (turn === undefined || e.turn === turn)) {
            ctl.abort();
            await it.return({ ok: true, value: null });
            return;
          }
        }
      } finally {
        await Promise.all(previews);
        if (follow === ctl) {
          follow = undefined;
          set({ running: false });
          const ref = get().project;
          if (ref) void refreshHistory(ref).catch(() => undefined);
        }
      }
    };

    /** Shows a conversation's events, and follows it when a turn is still going. */
    const adopt = async (id: string) => {
      follow?.abort();
      follow = undefined;
      const events = await allEvents(port(), id);
      fold = new Fold(events);
      set({ chatId: id, messages: fold.messages(), running: false });
      if (fold.running) void followTurn(id).catch(() => undefined);
    };

    return {
      open: readText(OPEN_KEY) === 'open',
      full: readText(FULL_KEY) === 'full',
      available: null,
      readDirs: [],
      messages: [],
      history: [],
      running: false,
      setOpen: (open) => {
        writeText(OPEN_KEY, open ? 'open' : 'closed');
        set({ open });
      },
      setFull: (full) => {
        writeText(FULL_KEY, full ? 'full' : 'side');
        set({ full });
      },
      setAvailable: (available, readDirs = []) => set({ available, readDirs }),
      answer: async (id, optionId) => {
        // Opening edit mode from the answer: the draft opens first, so the edits that follow land in it.
        const asked = fold.ask(id);
        if (asked?.kind === 'edit-mode' && optionId === 'open' && !ed().getState().draft) ed().getState().startDraft();
        fold.answer(id, optionId ?? '(cancelled)');
        show();
        const chat = get().chatId;
        if (!chat) return;
        try {
          await value(port().answer(newKey(), chat, { question: id, option: optionId ?? null }));
        } catch (e) {
          fold.note(`The answer did not reach the assistant. ${said(e)}`);
          show();
        }
      },
      restore: async () => {
        if (get().running) return;
        const ref = project();
        if (!isRef(ref)) return;
        const page = await value(port().conversations({ profile: EDITOR_PROFILE, ref, limit: 50 }));
        if (get().running) return;
        set({ project: ref, history: page.conversations.map(metaOf) });
        const newest = page.conversations[0];
        if (newest) return adopt(newest.id);
        follow?.abort();
        fold = new Fold();
        set({ chatId: undefined, messages: [] });
      },
      openChat: async (id) => {
        if (get().running) return;
        await adopt(id);
      },
      stop: async () => {
        const chat = get().chatId;
        if (!chat || !get().running) return;
        try {
          await value(port().stop(newKey(), chat));
        } catch (e) {
          // The service could not be told: stop following here, so the panel is free again.
          follow?.abort();
          follow = undefined;
          fold.fail(`Not stopped: ${said(e)}`);
          set({ running: false, messages: fold.messages() });
        }
      },
      reset: () => {
        follow?.abort();
        follow = undefined;
        fold = new Fold();
        set({ messages: [], chatId: undefined, running: false });
      },
      send: async (text, attachments = []) => {
        const msg = text.trim();
        if (!msg || get().running) return;
        const st = ed().getState();
        const mode = st.draft ? 'edit' : 'ask';
        const mine = fold;
        mine.pending(msg, attachments.map((a) => a.name));
        set({ running: true, messages: mine.messages() });
        try {
          const ref = project();
          if (!isRef(ref)) throw new Error('Open a project first: a chat is about one project.');
          if (mode === 'edit') await flush();
          let chat = get().chatId;
          if (!chat || get().project !== ref) {
            const c = await value(port().create(newKey(), { profile: EDITOR_PROFILE, ref, title: titleOf(msg) }));
            chat = c.id;
            set({ chatId: chat, project: ref, history: [metaOf(c), ...get().history.filter((h) => h.id !== c.id)] });
          }
          const context = contextLine(msg, { workflow: currentWorkflow(st), selection: st.ui.selection, mode });
          const t = await value(port().send(newKey(), chat, { text: context + msg, attachments: attachments.map(toWire), mode }));
          if (fold !== mine) return;
          await followTurn(chat, t.turn);
        } catch (e) {
          if (fold !== mine) return;
          mine.fail(said(e));
          set({ running: false, messages: mine.messages() });
        }
      },
    };
  });
}

// One store for the app. Kept across hot updates of this module, so editing code while the
// dev server runs does not drop the conversation.
const hot = import.meta.hot;
let chat: StoreApi<ChatState> | undefined = hot?.data?.chat as StoreApi<ChatState> | undefined;
if (hot)
  hot.dispose((data: { chat?: StoreApi<ChatState> }) => {
    data.chat = chat;
  });
export function chatStore(): StoreApi<ChatState> {
  chat ??= createChat();
  return chat;
}
export function useChat<T>(selector: (s: ChatState) => T): T {
  return useStore(chatStore(), selector);
}
