/**
 * Projects made before names were unique (G17) may share one. Nothing renames them on its own: the
 * project list says so quietly and links to the settings where one is renamed (tech lead, 2026-12-06).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SharedNames } from '../../src/project/ProjectPage';
import { blankProject, sharedIds, sharedNames } from '../../src/store/projects';
import { tellApart } from '../../src/project/sameName';
import { when } from '../../src/home/bits';

const meta = (id: string, name: string) => ({ id, name, updatedAt: 0, createdAt: Date.UTC(2026, 11, 4), revision: 1 });

describe('names two projects share', () => {
  it('are found as the Registry compares names: case and extra spaces do not count', () => {
    expect(sharedNames([meta('a', 'ship'), meta('b', 'Spec'), meta('c', '  Ship '), meta('d', 'SHIP')])).toEqual([{ name: 'ship', key: 'ship', ids: ['a', 'c', 'd'] }]);
    expect(sharedNames([meta('a', 'ship'), meta('b', 'ship 2')])).toEqual([]);
  });

  it('show one quiet line in the project list, linking to Project settings, and rename nothing', () => {
    const items = [meta('a', 'ship'), meta('b', 'Ship'), meta('c', 'WorkoutTracker')];
    const html = renderToStaticMarkup(<SharedNames items={items} current="b" />);
    expect(html).toBe('<p class="fb-shared-name">2 projects are named “ship”: <a class="fb-link" href="#/project">rename one</a></p>');
    // The open project is not one of them: the link opens the first at its settings.
    expect(renderToStaticMarkup(<SharedNames items={items} current="c" />)).toContain('<button type="button" class="fb-link">rename one</button>');
    expect(renderToStaticMarkup(<SharedNames items={[meta('a', 'ship'), meta('c', 'WorkoutTracker')]} current="c" />)).toBe('');
    expect(items.map((p) => p.name)).toEqual(['ship', 'Ship', 'WorkoutTracker']);
  });
});

describe('two projects that share a name', () => {
  const now = Date.UTC(2026, 11, 6, 17, 0);
  it('are both marked, and nothing else is', () => {
    expect([...sharedIds([meta('a', 'ship'), meta('b', 'Ship'), meta('c', 'other')])]).toEqual(['a', 'b']);
  });

  it('each say what differs: the workflows in it, when it last ran, when it was made, and never the id', () => {
    const doc = blankProject('ship');
    const wf = doc.workflows[0];
    if (wf === undefined) throw new Error('A blank project has its first workflow.');
    doc.workflows.push({ ...structuredClone(wf), id: 'deploy', name: 'Deploy' }, { ...structuredClone(wf), id: 'check', name: 'Check' });
    const runs = [
      { project: 'a', startedAt: new Date(now - 3 * 3600_000).toISOString() },
      { project: 'a', startedAt: new Date(now - 30 * 3600_000).toISOString() },
      { project: 'b', startedAt: new Date(now - 60_000).toISOString() },
    ];
    const first = wf.name;
    const said = tellApart({ id: 'a', createdAt: Date.UTC(2026, 11, 4, 12) }, doc, runs, now);
    expect(said).toMatch(new RegExp(`^3 workflows: ${first}, Deploy \\+1 · last run 3 h ago · made ${when(Date.UTC(2026, 11, 4, 12))}$`));
    expect(said).not.toContain('a ·');
    expect(tellApart({ id: 'z', createdAt: Date.UTC(2026, 11, 1) }, undefined, runs, now)).toBe(`never run · made ${when(Date.UTC(2026, 11, 1))}`);
  });
});
