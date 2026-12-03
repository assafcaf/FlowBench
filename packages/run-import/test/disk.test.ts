import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findOldRuns, readFolder, ridOf } from '../src/disk.js';
import { MINI_LOG, miniFolder, put, record, tmp, TRANSCRIPT, writeFolder } from './support.js';

describe('finding old runs on disk (CONV1)', () => {
  it('CONV1: a run folder is read as fb.sh left it, its internals out of the file list', async () => {
    const repo = tmp();
    const dir = writeFolder(repo, 'r1', miniFolder({ abandoned: 'gone\n', loops: { 'main.fix': { count: '2', target: 'main.write' }, 'main.half': { count: '1' }, 'main.t': { target: 'x' } }, waits: { 'main.ok': 'kind=gate' } }));
    put(join(dir, 'note.md'), 'a note');
    put(join(dir, 'out', 'deep.txt'), 'deep');
    put(join(dir, 'seq'), '3');
    put(join(dir, 'run.env'), 'X=1');
    put(join(dir, 'checks', 'a.status'), 'ok');
    put(join(dir, 'steps', 'README'), 'not a status');
    const f = await readFolder(dir);
    expect(f).toMatchObject({ log: MINI_LOG, abandoned: 'gone\n', steps: { 'main.write': 'done\n' }, gates: { 'main.ok': { decision: 'approve', comment: 'looks right' } }, waits: { 'main.ok': 'kind=gate' } });
    expect(f?.loops).toEqual({ 'main.fix': { count: '2', target: 'main.write' }, 'main.half': { count: '1' }, 'main.t': { target: 'x' } });
    expect(f?.files.sort()).toEqual(['abandoned', 'definition.json', 'log.md', 'note.md', 'out/deep.txt']);
    expect(await readFolder(join(repo, 'nope'))).toBeUndefined();
    expect(await readFolder(join(dir, 'log.md'))).toBeUndefined();
    const bare = writeFolder(repo, 'r2', { steps: {}, gates: { 'main.ok': { decision: 'go' } }, loops: {}, waits: {}, files: [] });
    mkdirSync(join(bare, 'log.md'));
    expect(await readFolder(bare)).toEqual({ steps: {}, gates: { 'main.ok': { decision: 'go' } }, loops: {}, waits: {}, files: [] });
  });

  it('CONV1: the studio records, their folders, transcripts and talks; run folders no record names; problems said', async () => {
    const app = tmp();
    const repo = realpathSync(tmp());
    const other = realpathSync(tmp());
    const gone = join(other, 'gone');
    const link = join(tmp(), 'link');
    symlinkSync(repo, link);
    const recs = join(app, '.flowbench', 'runs');
    // a studio record whose folder is still there
    put(join(recs, 'a1b2c3-r1.json'), record({ rid: 'a1b2c3-r1', runId: 'r1', folder: repo }));
    put(join(recs, 'a1b2c3-r1.ndjson'), TRANSCRIPT);
    put(join(recs, 'a1b2c3-r1.talk-0001.ndjson'), '');
    put(join(recs, 'a1b2c3-r1.talk-0002.ndjson'), '');
    writeFolder(repo, 'r1', miniFolder());
    // a record whose folder is gone, one with a run id that is not a folder name, a broken one, files that are not records
    put(join(recs, 'b1b2c3-r9.json'), record({ rid: 'b1b2c3-r9', runId: 'r9', folder: gone }));
    put(join(recs, 'f1b2c3-r9.json'), record({ rid: 'f1b2c3-r9', runId: 'r9', folder: other }));
    put(join(recs, 'c1b2c3-x.json'), record({ rid: 'c1b2c3-x', runId: '../x', folder: other }));
    put(join(recs, 'd1b2c3-bad.json'), '{"v":2}');
    put(join(recs, 'notarid.json'), '{}');
    put(join(recs, 'a1b2c3-r1.txt'), '');
    mkdirSync(join(recs, 'e1b2c3-dir.json'));
    // run folders no record names: one with a log, one without, one named oddly
    writeFolder(repo, 'r2', miniFolder());
    writeFolder(repo, 'r3', miniFolder({ log: undefined }));
    mkdirSync(join(repo, '.work', 'runs', 'bad name'), { recursive: true });
    // a run folder a record names (by its real path): not found twice
    writeFolder(other, 'r9', miniFolder());

    const found = await findOldRuns(app, { notes: link, gone: join(tmp(), 'missing') });
    expect(found.problems).toEqual(['d1b2c3-bad.json: the record is not a run record (v 1).']);
    const byRid = new Map(found.runs.map((r) => [r.rid, r]));
    // a run folder no record names is named by the folder as the disk spells it (on Windows that can differ from realpathSync's)
    const r2 = found.runs.find((r) => r.kind === 'folder' && r.runId === 'r2');
    expect(r2?.rid).toBe(ridOf(realpathSync.native(r2?.folder ?? '.'), 'r2'));
    expect([...byRid.keys()].sort()).toEqual(['a1b2c3-r1', 'b1b2c3-r9', 'c1b2c3-x', 'f1b2c3-r9', r2?.rid].sort());
    expect(byRid.get('a1b2c3-r1')).toMatchObject({ kind: 'studio', runId: 'r1', folder: repo, repo: 'notes', talks: 2, transcript: TRANSCRIPT });
    expect(byRid.get('a1b2c3-r1')?.dir?.log).toBe(MINI_LOG);
    expect(byRid.get('b1b2c3-r9')?.dir).toBeUndefined();
    expect(byRid.get('b1b2c3-r9')?.repo).toBeUndefined();
    expect(byRid.get('c1b2c3-x')?.dir).toBeUndefined();
    expect(r2).toMatchObject({ kind: 'folder', runId: 'r2', repo: 'notes', talks: 0 });
    expect(byRid.get('f1b2c3-r9')?.dir?.log).toBe(MINI_LOG);
    expect(ridOf('/repos/notes', 'r1')).toMatch(/^[0-9a-f]{6}-r1$/);
  });

  it('CONV1: an app folder with no records, and files it cannot read, are said', async () => {
    expect(await findOldRuns(tmp())).toEqual({ runs: [], problems: [] });
    // root reads everything, and Windows has no unreadable mode
    if (process.getuid?.() === 0 || process.platform === 'win32') return;
    const app = tmp();
    const repo = tmp();
    const recs = join(app, '.flowbench', 'runs');
    put(join(recs, 'a1b2c3-r1.json'), record({ rid: 'a1b2c3-r1', runId: 'r1', folder: repo }));
    chmodSync(join(recs, 'a1b2c3-r1.json'), 0o000);
    const dir = writeFolder(repo, 'r2', miniFolder());
    chmodSync(join(dir, 'log.md'), 0o000);
    const found = await findOldRuns(app, { notes: repo });
    expect(found.problems).toHaveLength(2);
    writeFileSync(join(tmp(), 'x'), '');
  });
});
