/**
 * The Inbox (notification center): project › run › request, newest first at every level; a link
 * to one request round-trips through the route; a notification's Open lands on that request.
 */
import { describe, expect, it } from 'vitest';
import { NO_PROJECT, firstLine, inboxCount, inboxGroups } from '../../src/runs/inboxModel';
import { createNotifier, openHref } from '../../src/runs/notify';
import { href, parseLocation, runHref } from '../../src/store/route';
import type { NeedsItem, RunSummary } from '../../src/runs/api';

const run = (rid: string, o: Partial<RunSummary> = {}): RunSummary => ({
  rid,
  runId: rid,
  folder: `/w/${rid}`,
  folderName: rid,
  command: '/feature',
  workflow: 'Feature',
  workflowId: 'main',
  state: 'needs-you',
  startedAt: '2026-11-30T07:00:00Z',
  open: 1,
  ...o,
});

const item = (rid: string, n: number, since: string, o: Partial<NeedsItem> = {}): NeedsItem => ({
  id: `${rid}:gate:${n}:${since}`,
  rid,
  kind: 'gate',
  step: 'Approve design',
  asks: 'tech-lead',
  question: 'Build this design?',
  answers: [{ id: 'approve', label: 'Approve' }],
  show: [],
  since,
  ...o,
});

const names: Record<string, string> = { a: 'Payments', b: 'Search' };
const nameOf = (p: string) => names[p];

describe('inboxGroups', () => {
  it('groups project › run › request, newest first at every level', () => {
    const runs = [
      run('r1', { project: 'a', open: 2 }),
      run('r2', { project: 'b' }),
      run('r3', { project: 'a' }),
      run('r4', { project: 'a', open: 0, state: 'running' }),
    ];
    const items = {
      r1: [item('r1', 1, '2026-11-30T08:00:00Z'), item('r1', 2, '2026-11-30T08:30:00Z', { kind: 'question', step: undefined, asks: 'coder', question: '## Which DB?\nPostgres or SQLite' })],
      r2: [item('r2', 1, '2026-11-30T08:45:00Z')],
      r3: [item('r3', 1, '2026-11-30T08:10:00Z')],
    };
    const g = inboxGroups(runs, items, nameOf);
    expect(g.map((x) => [x.name, x.count])).toEqual([
      ['Search', 1],
      ['Payments', 3],
    ]);
    // a running run with nothing open is not in the Inbox
    expect(g[1]!.runs.map((r) => r.run.rid)).toEqual(['r1', 'r3']);
    // two agents of one run read apart: who asks is in each head
    expect(g[1]!.runs[0]!.requests.map((r) => [r.head, r.line])).toEqual([
      ['coder asks', 'Which DB?'],
      ['Approve design · you decide', 'Build this design?'],
    ]);
    expect(inboxCount(g)).toBe(4);
  });

  it('counts what is not read yet, leaves answered ones out, and names runs from before projects', () => {
    const g = inboxGroups(
      [run('old', { open: 3 }), run('x', { project: 'gone' })],
      { old: [item('old', 1, '2026-11-30T08:00:00Z'), item('old', 2, '2026-11-30T08:05:00Z', { answered: { answer: 'approve', label: 'Approve', at: '2026-11-30T08:06:00Z', by: 'you' } })] },
      nameOf,
    );
    const old = g.find((x) => !x.project)!;
    expect(old.name).toBe(NO_PROJECT);
    expect(old.runs[0]!.requests).toHaveLength(1);
    expect(old.runs[0]!.unread).toBe(2);
    expect(old.count).toBe(3);
    // a project this browser does not have: its id
    expect(g.find((x) => x.project === 'gone')!.name).toBe('gone');
  });

  it('is empty when nothing needs you', () => {
    expect(inboxGroups([run('r', { open: 0, state: 'done' })], {}, nameOf)).toEqual([]);
  });

  it('firstLine drops Markdown marks and blank lines', () => {
    expect(firstLine('\n\n- **Pick** one\nmore')).toBe('Pick one');
    expect(firstLine('**Implement** failed: `npm test` exited 1')).toBe('Implement failed: npm test exited 1');
    expect(firstLine('> quoted')).toBe('quoted');
  });
});

describe('a link to one request', () => {
  const id = 'abc-feature-1:gate:main.approve:2026-11-30T07:40:00Z';
  it('round-trips through the route', () => {
    const h = runHref('abc-feature-1', 'demo', id);
    expect(h).toBe(`#/p/demo/runs/abc-feature-1/item/${encodeURIComponent(id)}`);
    expect(parseLocation(h)).toEqual({ project: 'demo', route: { screen: 'run', rid: 'abc-feature-1', item: id } });
    expect(href({ screen: 'run', rid: 'r' }, 'demo')).toBe('#/p/demo/runs/r');
    expect(parseLocation('#/p/demo/runs/r/item').route.screen).toBe('notfound');
  });

  it('opens in the run’s own project, or the open one when this browser lacks it', () => {
    expect(openHref({ rid: 'r', project: 'b' }, () => true, 'i')).toBe('#/p/b/runs/r/item/i');
  });

  it('a notification’s Open lands on that request', async () => {
    const opened: unknown[] = [];
    let open: (() => void) | undefined;
    const n = createNotifier({
      where: () => ({ visible: true, onThatRun: false, permission: 'default' }),
      toast: (_t, o) => (open = o),
      open: (...a) => void opened.push(a),
      items: async () => [item('r1', 1, '2026-11-30T08:00:00Z')],
    });
    await n.summary(run('r1', { open: 0 }), run('r1', { project: 'a' }));
    open!();
    expect(opened).toEqual([['r1', 'a', 'r1:gate:1:2026-11-30T08:00:00Z']]);
  });
});
