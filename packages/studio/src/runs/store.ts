/**
 * The server's run records: `<root>/.flowbench/runs/<rid>.json` (written atomically) and the
 * transcript `<rid>.ndjson` (one TranscriptLine per line, appended). Gitignored, this machine only.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
    /** When the record was last written (any process), 0 when it is not there. */
    stamp(rid: string): number {
      try {
        return statSync(file(rid, 'json')).mtimeMs;
      } catch {
        return 0;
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
    /** Every line of the transcript, every voice (a review reads them all). */
    all(rid: string): TranscriptLine[] {
      return readLines<TranscriptLine>(file(rid, 'ndjson'), Number.MAX_SAFE_INTEGER);
    },
    /** The last `limit` lines of the transcript. */
    lines(rid: string, limit = MAX_LINES): TranscriptLine[] {
      return readLines<TranscriptLine>(file(rid, 'ndjson'), limit);
    },
    /**
     * The last `limit` lines of each voice (the orchestrator, each agent), in transcript order, and
     * how many earlier lines each voice has on disk: a busy agent never pushes another out of view.
     */
    voices(rid: string, limit = MAX_LINES): { lines: TranscriptLine[]; earlier: Record<string, number> } {
      const all = readLines<TranscriptLine>(file(rid, 'ndjson'), Number.MAX_SAFE_INTEGER);
      const count = new Map<string, number>();
      for (const l of all) count.set(l.lane ?? '', (count.get(l.lane ?? '') ?? 0) + 1);
      const seen = new Map<string, number>();
      const lines: TranscriptLine[] = [];
      for (const l of all) {
        const v = l.lane ?? '';
        const i = (seen.get(v) ?? 0) + 1;
        seen.set(v, i);
        if (i > count.get(v)! - limit) lines.push(l);
      }
      const earlier: Record<string, number> = {};
      for (const [v, n] of count) if (n > limit) earlier[v] = n - limit;
      return { lines, earlier };
    },
    /** One voice's lines before the `have` latest ones the reader holds: at most `n`, and how many are earlier still. */
    earlier(rid: string, lane: string, have: number, n = 200): { lines: TranscriptLine[]; earlier: number } {
      const mine = readLines<TranscriptLine>(file(rid, 'ndjson'), Number.MAX_SAFE_INTEGER).filter((l) => (l.lane ?? '') === lane);
      const end = Math.max(0, mine.length - Math.max(0, have));
      const start = Math.max(0, end - n);
      return { lines: mine.slice(start, end), earlier: start };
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
