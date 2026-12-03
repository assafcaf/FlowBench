/**
 * Service tokens (ADR-0023, ADR-0024): random secrets kept in files only their owner reads (0600),
 * made once and then read. `startApp` keeps them beside the Gateway's data; in containers the
 * `keys` job makes them in their own volume before any service starts (ADR-0032).
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 256 random bits, URL-safe. */
export const secret = (): string => randomBytes(32).toString('base64url');

/** A secret kept in `file` (0600): read when it is there, else made once (never overwritten). */
export async function secretFile(file: string, make: () => string): Promise<string> {
  try {
    return (await readFile(file, 'utf8')).trim();
  } catch {
    const s = make();
    await writeFile(file, `${s}\n`, { mode: 0o600, flag: 'wx' });
    return s;
  }
}

/** The service secrets the containers share, by file name in the keys folder: two service tokens and the launch key (ADR-0033). */
export const SERVICE_TOKENS = ['engine.token', 'assistant.token', 'launcher.key'] as const;

/** KEYS1: makes each service token in `dir` that is not there yet (the folder 0700); answers the files made. */
export async function ensureKeys(dir: string, make: () => string = secret): Promise<string[]> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const made: string[] = [];
  for (const name of SERVICE_TOKENS) {
    const file = join(dir, name);
    let there = true;
    try {
      await readFile(file);
    } catch {
      there = false;
    }
    if (!there) made.push(file);
    await secretFile(file, make);
  }
  return made;
}
