/**
 * The Assistant's files, inside its data folder only (ADR-0008): one folder per conversation (the
 * agent's working folder; attached files are saved under `attachments/<turn>/`), the profiles'
 * instructions it reads, and the grant files of running turns (`grants/<turn>`, owner-only, removed
 * when the turn ends). Asynchronous throughout: it runs on the serving path (A7).
 */
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { SendMessage } from '@flowbench/contracts';
import type { PromptBlock } from './turns.js';

/** AA7: a profile's instructions file is at most 256 KiB. */
export const INSTRUCTIONS_MAX_BYTES = 256 * 1024;

/** `p` resolved: the longest part of it that exists, through its links, then the rest as given (bounded by the path's depth). */
export async function realOf(p: string): Promise<string> {
  const tail: string[] = [];
  let cur = resolve(p);
  for (let i = 0; i < 4096; i += 1) {
    try {
      const r = await realpath(cur);
      return tail.length === 0 ? r : join(r, ...tail.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) break;
      tail.push(basename(cur));
      cur = up;
    }
  }
  return resolve(p);
}

export interface Files {
  /** The conversation's folder, made when missing. */
  folder(conversation: string): Promise<string>;
  /** The person's message as the agent gets it: text attachments inline, images as images, other files saved for it to read. */
  prompt(conversation: string, turn: string, message: SendMessage): Promise<PromptBlock[]>;
  instructions(path: string): Promise<string>;
  /** Keep a grant for one turn; answers its file. */
  grant(turn: string, grant: string): Promise<string>;
  dropGrant(turn: string): Promise<void>;
  /** Write a turn's mode for its gated tool server to read (`ask` or `edit`); answers its file. */
  mode(turn: string, mode: 'ask' | 'edit'): Promise<string>;
  dropMode(turn: string): Promise<void>;
  /** A path with every link in it resolved, as far as it exists (the rest kept as given). */
  real(path: string): Promise<string>;
  remove(conversation: string): Promise<void>;
}

/** A name safe as one file name on every system: no folder, no control or reserved characters. */
export function safeName(name: string): string {
  let s = '';
  for (const c of basename(name.replace(/\\/g, '/'))) s += c < ' ' || '<>:"|?*'.includes(c) ? '_' : c;
  return s === '' || s === '.' || s === '..' ? 'file' : s;
}

const escapeAttr = (s: string): string => s.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c] ?? c);

export function diskFiles(dataDir: string): Files {
  const folderOf = (c: string): string => join(dataDir, 'conversations', c);
  const grantOf = (t: string): string => join(dataDir, 'grants', t);
  return {
    folder: async (c) => {
      const d = folderOf(c);
      await mkdir(d, { recursive: true });
      return d;
    },
    prompt: async (c, turn, m) => {
      const blocks: PromptBlock[] = [];
      const used = new Set<string>();
      for (const a of m.attachments) {
        if (a.kind === 'text') blocks.push({ type: 'text', text: `<attachment name="${escapeAttr(a.name)}">\n${a.text}\n</attachment>` });
        else if (a.kind === 'image') blocks.push({ type: 'image', mimeType: a.mediaType, data: a.data, name: a.name });
        else {
          const dir = join(folderOf(c), 'attachments', turn);
          await mkdir(dir, { recursive: true });
          // two files of one name in one message: the second is numbered, never written over the first
          let name = safeName(a.name);
          for (let i = 2; used.has(name) && i <= 1000; i++) name = `${String(i)}-${safeName(a.name)}`;
          used.add(name);
          const path = join(dir, name);
          await writeFile(path, Buffer.from(a.data, 'base64'), { flag: 'wx' });
          blocks.push({ type: 'text', text: `Attached file ${a.name} is saved at ${path}. Read it there.` });
        }
      }
      blocks.push({ type: 'text', text: m.text });
      return blocks;
    },
    instructions: async (path) => {
      const st = await stat(path);
      if (!st.isFile() || st.size > INSTRUCTIONS_MAX_BYTES) throw new Error(`The instructions file ${path} is not a file of at most ${String(INSTRUCTIONS_MAX_BYTES)} bytes.`);
      return readFile(path, 'utf8');
    },
    grant: async (turn, grant) => {
      await mkdir(join(dataDir, 'grants'), { recursive: true, mode: 0o700 });
      const path = grantOf(turn);
      await writeFile(path, grant, { mode: 0o600, flag: 'wx' });
      return path;
    },
    dropGrant: (turn) => rm(grantOf(turn), { force: true }),
    mode: async (turn, mode) => {
      await mkdir(join(dataDir, 'modes'), { recursive: true });
      const path = join(dataDir, 'modes', turn);
      await writeFile(path, mode);
      return path;
    },
    dropMode: (turn) => rm(join(dataDir, 'modes', turn), { force: true }),
    real: realOf,
    remove: (c) => rm(folderOf(c), { recursive: true, force: true }),
  };
}
