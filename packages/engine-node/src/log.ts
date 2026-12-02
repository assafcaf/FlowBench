/** The run log on disk: one JSON line per event, appended and flushed before the engine goes on. */
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineEvent } from '@flowbench/contracts';
import type { LogStore } from '@flowbench/engine';

export class FileLogStore implements LogStore {
  constructor(readonly dir: string) {}

  path(runId: string): string {
    if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error(`Not a run id: ${runId}`);
    return join(this.dir, `${runId}.jsonl`);
  }

  async load(runId: string): Promise<EngineEvent[]> {
    const p = this.path(runId);
    if (!existsSync(p)) return [];
    const out: EngineEvent[] = [];
    const lines = readFileSync(p, 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as EngineEvent;
        if (e.seq !== out.length + 1) break;
        out.push(e);
      } catch {
        break;
      }
    }
    // a line cut short by a crash mid-write is the last one: what came before stands, the rest goes
    if (out.length < lines.filter((l) => l.trim()).length) writeFileSync(p, out.map((e) => JSON.stringify(e)).join('\n') + (out.length ? '\n' : ''));
    return out;
  }

  async append(runId: string, events: EngineEvent[]): Promise<void> {
    if (!events.length) return;
    mkdirSync(this.dir, { recursive: true });
    const p = this.path(runId);
    appendFileSync(p, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    const fd = openSync(p, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
