/**
 * Saved Claude panel conversations, per workflow (keyed by harness name), so a reload of the
 * editor restores the chat and the Agent SDK session resumes. One JSON file per key under
 * `<root>/.flowbench/chat/` (gitignored): the current chat id and the last MAX_CHATS chats.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_CHATS = 20;
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A saved conversation. Messages are the panel's, stored as they are. */
export interface SavedChat {
  id: string;
  title: string;
  sessionId?: string;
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

interface ChatFile {
  current: string | null;
  chats: SavedChat[];
}

export class ChatError extends Error {}

export const validKey = (k: unknown): k is string => typeof k === 'string' && KEY_RE.test(k);

export function validChat(c: unknown): c is SavedChat {
  if (!c || typeof c !== 'object') return false;
  const x = c as Record<string, unknown>;
  return (
    typeof x.id === 'string' && ID_RE.test(x.id) &&
    typeof x.title === 'string' &&
    (x.sessionId === undefined || typeof x.sessionId === 'string') &&
    typeof x.createdAt === 'number' && typeof x.updatedAt === 'number' &&
    Array.isArray(x.messages)
  );
}

const meta = (c: SavedChat): ChatMeta => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, count: c.messages.length });

export function chatStore(root: string) {
  const dir = join(root, '.flowbench', 'chat');
  const fileOf = (key: string) => {
    if (!validKey(key)) throw new ChatError(`"${key}" is not a workflow key.`);
    return join(dir, `${key}.json`);
  };
  const read = (key: string): ChatFile => {
    const f = fileOf(key);
    if (!existsSync(f)) return { current: null, chats: [] };
    try {
      const v = JSON.parse(readFileSync(f, 'utf8')) as ChatFile;
      return { current: typeof v.current === 'string' ? v.current : null, chats: Array.isArray(v.chats) ? v.chats.filter(validChat) : [] };
    } catch {
      return { current: null, chats: [] };
    }
  };
  const write = (key: string, v: ChatFile) => {
    mkdirSync(dir, { recursive: true });
    const f = fileOf(key);
    if (!v.chats.length && v.current === null) return rmSync(f, { force: true });
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n');
    renameSync(tmp, f);
  };

  return {
    dir,
    /** The current chat for `key` and the list to reopen older ones (newest first). */
    load(key: string): { current: SavedChat | null; list: ChatMeta[] } {
      const v = read(key);
      return { current: v.chats.find((c) => c.id === v.current) ?? null, list: v.chats.map(meta) };
    },
    get(key: string, id: string): SavedChat | null {
      return read(key).chats.find((c) => c.id === id) ?? null;
    },
    /** Save `chat` as the current one for `key`; when it was saved under another key (the
     *  workflow was renamed), move it. Keeps the newest MAX_CHATS. */
    save(key: string, chat: SavedChat, previousKey?: string): void {
      if (!validChat(chat)) throw new ChatError('That is not a chat.');
      if (previousKey && previousKey !== key && validKey(previousKey)) {
        const old = read(previousKey);
        write(previousKey, { current: old.current === chat.id ? null : old.current, chats: old.chats.filter((c) => c.id !== chat.id) });
      }
      const v = read(key);
      const chats = [chat, ...v.chats.filter((c) => c.id !== chat.id)].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_CHATS);
      write(key, { current: chat.id, chats });
    },
    /** Make `id` current (reopen an old chat), or none (New chat). */
    setCurrent(key: string, id: string | null): void {
      const v = read(key);
      if (id !== null && !v.chats.some((c) => c.id === id)) throw new ChatError(`There is no chat "${id}".`);
      write(key, { current: id, chats: v.chats });
    },
  };
}

export type ChatStore = ReturnType<typeof chatStore>;
