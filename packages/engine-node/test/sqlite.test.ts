import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { SqliteLogStore, sqliteAvailable } from '../src/index.js';

const ev = (seq: number): EngineEvent => ({ type: 'Stopped', seq, at: '2026-12-02T00:00:00Z' });

describe.skipIf(!sqliteAvailable())('engine database (SQLite)', () => {
  it('keeps each run in order and survives a reopen', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'fb-db-')), 'engine.db');
    const a = new SqliteLogStore(path);
    await a.append('r1', [ev(1), ev(2)]);
    await a.append('r2', [ev(1)]);
    a.close();
    const b = new SqliteLogStore(path);
    expect((await b.load('r1')).map((e) => e.seq)).toEqual([1, 2]);
    expect(b.runs()).toEqual(['r1', 'r2']);
    b.close();
  });

  it('refuses a second write to the same place, all or nothing', async () => {
    const s = new SqliteLogStore(':memory:');
    await s.append('r1', [ev(1)]);
    await expect(s.append('r1', [ev(2), ev(1)])).rejects.toThrow();
    expect((await s.load('r1')).map((e) => e.seq)).toEqual([1]);
  });
});
