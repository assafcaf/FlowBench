/**
 * FLOW-76: the Run dialog draws its rows at once and fills each row's git as it answers. A slow
 * repository holds back only its own row: the others can be picked, and a picked row is planned,
 * while it is still being checked.
 */
import { describe, expect, it } from 'vitest';
import { readFolderGit, readFolderRows, type FolderGit, type ListedFolder } from '../../src/runs/api';
import { carryGit, fillGit, folderOrder, folderState, readyFolder, settlePick } from '../../src/runs/dialogModel';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ROWS = [
  { path: '/w/app', name: 'app', dressed: false, commands: [] },
  { path: '/w/notes', name: 'notes', dressed: false, commands: [] },
];

/** A launcher whose `/w/notes` git answers only when the test releases it. */
function launcher() {
  const urls: string[] = [];
  let release: (git: FolderGit) => void = () => undefined;
  const slow = new Promise<FolderGit>((r) => (release = r));
  const f = (async (u: string) => {
    urls.push(u);
    if (u.includes('/folders/adding')) return json({ ok: true });
    if (u.includes('/folders?')) return json({ ok: true, folders: ROWS });
    const folder = new URL(u, 'http://x').searchParams.get('folder');
    if (folder === '/w/notes') return json({ ok: true, path: folder, git: await slow });
    if (folder === '/w/app') return json({ ok: true, path: folder, git: { repo: true, branch: 'main', dirty: 0 } });
    return json({ ok: false, error: 'The server that prepares repositories does not answer.' }, 503);
  }) as typeof fetch;
  return { f, urls, release };
}

const texts = (fs: ListedFolder[]) => fs.map((x) => [x.name, folderState(x).text]);
const ok = (x: ListedFolder) => folderState(x).ok;
const first = (fs: ListedFolder[]): ListedFolder => {
  const x = fs[0];
  if (x === undefined) throw new Error('no row');
  return x;
};

describe('the Run dialog\'s rows (FLOW-76)', () => {
  it('draws every row at once, fills each as it answers, and a slow one holds back only its own row', async () => {
    const l = launcher();
    const r = await readFolderRows('p1', l.f);
    expect(l.urls).toEqual(['/__flowbench/gateway/v1/launch/folders?git=later&project=p1', '/__flowbench/claude/runs/folders/adding?project=p1']);
    // the rows are drawn before any git answers: each says so and can be picked
    let rows = folderOrder(carryGit(r.folders, undefined), ok);
    expect(texts(rows)).toEqual([
      ['app', 'Checking…'],
      ['notes', 'Checking…'],
    ]);
    expect(rows.every(ok)).toBe(true);
    expect(readyFolder(rows, '/w/app')).toBeUndefined();

    // each row's git is asked on its own; the fast one answers while the slow one is still out
    const app = readFolderGit('/w/app', l.f).then((git) => (rows = fillGit(rows, '/w/app', { git })));
    const notes = readFolderGit('/w/notes', l.f).then((git) => (rows = fillGit(rows, '/w/notes', { git })));
    await app;
    expect(l.urls.slice(2)).toEqual(['/__flowbench/gateway/v1/launch/folders/state?folder=%2Fw%2Fapp', '/__flowbench/gateway/v1/launch/folders/state?folder=%2Fw%2Fnotes']);
    expect(texts(rows)).toEqual([
      ['app', 'Runs from main'],
      ['notes', 'Checking…'],
    ]);
    // app is planned now; notes, picked, waits for its own answer only
    expect(readyFolder(rows, '/w/app')).toBe('/w/app');
    expect(readyFolder(rows, '/w/notes')).toBeUndefined();
    // nothing is picked for you while a row is unanswered (the only usable one is not known yet)
    expect(settlePick(rows, undefined, { hand: false })).toEqual({ same: true });
    expect(settlePick(rows, '/w/notes', { hand: true })).toEqual({ same: true });

    l.release({ repo: false, dirty: 0 });
    await notes;
    expect(texts(rows)).toEqual([
      ['app', 'Runs from main'],
      ['notes', 'Not a git repository'],
    ]);
    // a picked row that cannot run is let go; with nothing picked by hand, the one that can run is picked
    expect(settlePick(rows, '/w/notes', { hand: true })).toEqual({ path: undefined });
    expect(settlePick(rows, undefined, { hand: false })).toEqual({ path: '/w/app' });
    expect(settlePick(rows, undefined, { hand: true })).toEqual({ same: true });
    expect(settlePick(rows, '/w/app', { hand: true })).toEqual({ same: true });

    // read again: each row keeps what it showed until its new answer comes (no flicker back to Checking…)
    rows = carryGit((await readFolderRows('p1', l.f)).folders, rows);
    expect(texts(rows)).toEqual([
      ['app', 'Runs from main'],
      ['notes', 'Not a git repository'],
    ]);
  });

  it('a row whose git does not answer says why, with Look again; an older server\'s rows come with their git', async () => {
    const l = launcher();
    const err = await readFolderGit('/w/gone', l.f).then(
      () => '',
      (e: Error) => e.message,
    );
    const rows = fillGit([{ path: '/w/gone', name: 'gone', dressed: false, commands: [], git: { repo: true, dirty: 0 } }], '/w/gone', { error: err });
    expect(rows[0]?.git).toBeUndefined();
    expect(folderState(first(rows))).toEqual({ icon: 'error', text: 'Couldn\'t check it', ok: false, fix: { text: 'The server that prepares repositories does not answer.', act: 'look' } });
    expect(readyFolder(rows, '/w/gone')).toBeUndefined();
    expect(readyFolder(rows, undefined)).toBeUndefined();
    expect(readyFolder(undefined, '/w/gone')).toBeUndefined();
    // an answer clears the error
    expect(folderState(first(fillGit(rows, '/w/gone', { git: { repo: true, dirty: 0 } }))).text).toBe('Runs from its commit');
    // an older server's full row is used as it is
    const full = { path: '/w/old', name: 'old', dressed: false, commands: [], git: { repo: true, branch: 'dev', dirty: 2 } };
    expect(carryGit([full], undefined)).toEqual([full]);
    expect(readyFolder([full], '/w/old')).toBe('/w/old');
  });
});
