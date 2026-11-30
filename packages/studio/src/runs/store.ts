/**
 * The server's run records: `<root>/.flowbench/runs/<rid>.json` (written atomically) and the
 * transcript `<rid>.ndjson` (one TranscriptLine per line, appended). Gitignored, this machine only.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunRecord, TalkLine, TranscriptLine } from './types.js';

export const MAX_LINES = 500;
const RID = /^[0-9a-f]{6}-[A-Za-z0-9_.-]+$/;
export const validRid = (rid: string): boolean => RID.test(rid) && !rid.includes('..');
export const validTid = (tid: string): boolean => /^[0-9a-f]{8}$/.test(tid);

function readLines<T>(f: string, limit: number): T[] {
  let text = '';
  try {
    text = readFileSync(f, 'utf8');
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const l of text.split('\n').slice(-limit - 1)) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l) as T);
    } catch {
      /* a torn last line */
    }
  }
  return out.slice(-limit);
}

export function runStore(root: string) {
  const dir = join(root, '.flowbench', 'runs');
  const file = (rid: string, ext: string) => {
    if (!validRid(rid)) throw new Error(`"${rid}" is not a run id.`);
    return join(dir, `${rid}.${ext}`);
  };
  return {
    dir,
    list(): RunRecord[] {
      if (!existsSync(dir)) return [];
      const out: RunRecord[] = [];
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        const r = this.get(f.slice(0, -'.json'.length));
        if (r) out.push(r);
      }
      return out;
    },
    get(rid: string): RunRecord | undefined {
      if (!validRid(rid)) return undefined;
      try {
        const r = JSON.parse(readFileSync(file(rid, 'json'), 'utf8')) as RunRecord;
        return r?.v === 1 && r.rid === rid ? r : undefined;
      } catch {
        return undefined;
      }
    },
    save(r: RunRecord): void {
      mkdirSync(dir, { recursive: true });
      const f = file(r.rid, 'json');
      const tmp = `${f}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(r, null, 2) + '\n');
      renameSync(tmp, f);
    },
    append(rid: string, line: TranscriptLine): void {
      mkdirSync(dir, { recursive: true });
      appendFileSync(file(rid, 'ndjson'), JSON.stringify(line) + '\n');
    },
    /** The last `limit` lines of the transcript. */
    lines(rid: string, limit = MAX_LINES): TranscriptLine[] {
      return readLines<TranscriptLine>(file(rid, 'ndjson'), limit);
    },
    /** A talk's lines: `<rid>.talk-<tid>.ndjson`. */
    talkAppend(rid: string, tid: string, line: TalkLine): void {
      if (!validTid(tid)) throw new Error(`"${tid}" is not a talk id.`);
      mkdirSync(dir, { recursive: true });
      appendFileSync(file(rid, `talk-${tid}.ndjson`), JSON.stringify(line) + '\n');
    },
    /** Deletes a run's record, transcript and talks. */
    remove(rid: string): void {
      if (!validRid(rid) || !existsSync(dir)) return;
      for (const f of readdirSync(dir)) if (f === `${rid}.json` || f === `${rid}.ndjson` || (f.startsWith(`${rid}.talk-`) && f.endsWith('.ndjson'))) rmSync(join(dir, f), { force: true });
    },
    talkLines(rid: string, tid: string, limit = MAX_LINES): TalkLine[] {
      if (!validTid(tid)) return [];
      return readLines<TalkLine>(file(rid, `talk-${tid}.ndjson`), limit);
    },
  };
}

export type RunStore = ReturnType<typeof runStore>;
