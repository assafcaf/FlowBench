/**
 * Where Claude panel chats are kept: the local server (packages/studio, `.flowbench/chat/`),
 * mirrored to localStorage so a chat survives even when the server is restarted without it.
 */
import { BASE } from './client';

export interface SavedChat {
  id: string;
  title: string;
  sessionId?: string;
  /** What the agent session was opened with (agent, model, folder, instructions hash). */
  session?: { agent: string; model?: string; cwd: string; instructions: string };
  createdAt: number;
  updatedAt: number;
  messages: unknown[];
}

export interface ChatMeta {
  id: string;
  title: string;
  updatedAt: number;
  count: number;
}

export interface ChatBackend {
  load: (key: string) => Promise<{ current: SavedChat | null; list: ChatMeta[] }>;
  get: (key: string, id: string) => Promise<SavedChat | null>;
  save: (key: string, chat: SavedChat, previousKey?: string) => Promise<void>;
  setCurrent: (key: string, id: string | null) => Promise<void>;
}

const mirrorKey = (key: string) => `flowbench.chat.${key}`;

function mirror(key: string): SavedChat | null {
  try {
    const t = localStorage.getItem(mirrorKey(key));
    return t ? (JSON.parse(t) as SavedChat) : null;
  } catch {
    return null;
  }
}
function setMirror(key: string, c: SavedChat | null) {
  try {
    if (c) localStorage.setItem(mirrorKey(key), JSON.stringify(c));
    else localStorage.removeItem(mirrorKey(key));
  } catch {
    /* storage full or off: the server copy is enough */
  }
}

/** The server, with the localStorage mirror as a fallback. */
export function chatBackend(fetchFn: typeof fetch = (...a) => fetch(...a)): ChatBackend {
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const r = await fetchFn(`${BASE}${path}`, init);
    const j = (await r.json()) as T & { ok?: boolean; error?: string };
    if (!r.ok || j.ok === false) throw new Error(j.error ?? `The Claude server answered ${r.status}.`);
    return j;
  };
  const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return {
    load: async (key) => {
      try {
        const r = await call<{ current: SavedChat | null; list: ChatMeta[] }>(`/chats?key=${encodeURIComponent(key)}`);
        const local = mirror(key);
        // The mirror wins when it is newer (the server was away while the chat went on).
        const current = local && (!r.current || (local.id === r.current.id && local.updatedAt > r.current.updatedAt)) ? local : r.current;
        return { current, list: r.list };
      } catch {
        const local = mirror(key);
        return { current: local, list: local ? [{ id: local.id, title: local.title, updatedAt: local.updatedAt, count: local.messages.length }] : [] };
      }
    },
    get: async (key, id) => {
      try {
        return (await call<{ chat: SavedChat | null }>(`/chats?key=${encodeURIComponent(key)}&id=${encodeURIComponent(id)}`)).chat;
      } catch {
        const local = mirror(key);
        return local?.id === id ? local : null;
      }
    },
    save: async (key, chat, previousKey) => {
      setMirror(key, chat);
      if (previousKey) setMirror(previousKey, null);
      await call('/chats', send('PUT', { key, chat, ...(previousKey ? { previousKey } : {}) }));
    },
    setCurrent: async (key, id) => {
      if (id === null) setMirror(key, null);
      await call('/chats/current', send('POST', { key, id }));
    },
  };
}

/** An in-memory backend (tests, and a fallback shape to copy). */
export function memoryBackend(): ChatBackend & { files: Map<string, { current: string | null; chats: SavedChat[] }> } {
  const files = new Map<string, { current: string | null; chats: SavedChat[] }>();
  const file = (k: string) => files.get(k) ?? { current: null, chats: [] };
  return {
    files,
    load: async (key) => {
      const f = file(key);
      return { current: f.chats.find((c) => c.id === f.current) ?? null, list: f.chats.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, count: c.messages.length })) };
    },
    get: async (key, id) => file(key).chats.find((c) => c.id === id) ?? null,
    save: async (key, chat, previousKey) => {
      if (previousKey && previousKey !== key) {
        const p = file(previousKey);
        files.set(previousKey, { current: p.current === chat.id ? null : p.current, chats: p.chats.filter((c) => c.id !== chat.id) });
      }
      const f = file(key);
      files.set(key, { current: chat.id, chats: [structuredClone(chat), ...f.chats.filter((c) => c.id !== chat.id)] });
    },
    setCurrent: async (key, id) => {
      files.set(key, { ...file(key), current: id });
    },
  };
}
