/**
 * QA P5-4: every dialog message that tells the person to do something carries that action's
 * button. A failed stage's fix and a dialog note with an action render the button; the button
 * calls the action the server named.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LaunchAct, LaunchStep } from '../../src/runs/api';
import { ACT_LABEL } from '../../src/runs/dialogModel';
import { DialogNote, StageRow } from '../../src/runs/LaunchRows';

const ACTS = Object.keys(ACT_LABEL) as LaunchAct[];
const failed = (act: LaunchAct): LaunchStep => ({ stage: 'check', state: 'failed', text: 'It cannot run', fix: { text: 'Do the thing.', act } });
const buttons = (html: string) => [...html.matchAll(/<button[^>]*data-act="([a-z]+)"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[1], m[2]]);
const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&gt;/g, '>');

describe('a message that asks for an action carries its button (QA P5-4)', () => {
  it.each(ACTS)('a failed stage whose fix is "%s" draws its words and that button', (act) => {
    const html = renderToStaticMarkup(<StageRow s={failed(act)} onAct={() => undefined} />);
    expect(html).toContain('Do the thing.');
    expect(buttons(html).map(([a, l]) => [a, decode(l!)])).toEqual([[act, ACT_LABEL[act]]]);
  });

  it('a stage that did not fail, or has no fix, draws no button', () => {
    expect(buttons(renderToStaticMarkup(<StageRow s={{ stage: 'check', state: 'done', text: 'Fine', note: "a.ts isn't committed, so this run won't see it." }} onAct={() => undefined} />))).toEqual([]);
    expect(buttons(renderToStaticMarkup(<StageRow s={{ stage: 'start', state: 'failed', text: 'Refused.' }} onAct={() => undefined} />))).toEqual([]);
  });

  it('a note with an action draws its button; one without (the fields to fill are right there) does not', () => {
    expect(buttons(renderToStaticMarkup(<DialogNote note={{ text: 'The plan is too old.', act: 'look' }} onAct={() => undefined} />))).toEqual([['look', 'Look again']]);
    expect(buttons(renderToStaticMarkup(<DialogNote note={{ text: 'Write request first.' }} onAct={() => undefined} />))).toEqual([]);
  });

  it('pressing it does the action named', () => {
    const done: LaunchAct[] = [];
    const el = StageRow({ s: failed('replace'), onAct: (a) => done.push(a) });
    // find the button element in the tree and press it
    const press = (n: unknown): boolean => {
      if (!n || typeof n !== 'object') return false;
      const p = (n as { props?: { onClick?: () => void; 'data-act'?: string; children?: unknown } }).props;
      if (p?.['data-act'] && p.onClick) {
        p.onClick();
        return true;
      }
      const c = p?.children;
      return Array.isArray(c) ? c.some(press) : press(c);
    };
    expect(press(el)).toBe(true);
    expect(done).toEqual(['replace']);
  });
});
