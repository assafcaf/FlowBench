/**
 * Projects made before names were unique (G17) may share one. Nothing renames them on its own: the
 * project list says so quietly and links to the settings where one is renamed (tech lead, 2026-12-06).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SharedNames } from '../../src/project/ProjectPage';
import { sharedNames } from '../../src/store/projects';

const meta = (id: string, name: string) => ({ id, name, updatedAt: 0, revision: 1 });

describe('names two projects share', () => {
  it('are found as the Registry compares names: case and extra spaces do not count', () => {
    expect(sharedNames([meta('a', 'ship'), meta('b', 'Spec'), meta('c', '  Ship '), meta('d', 'SHIP')])).toEqual([{ name: 'ship', ids: ['a', 'c', 'd'] }]);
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
