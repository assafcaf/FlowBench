/** ADR-0063: a block says, in plain words, whether each try a loop sends back starts fresh or continues the session. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentStep } from '@flowbench/schema';
import { EachTry } from '../../src/inspector/StepDetails';
import { exampleDoc } from '../../src/store/persist';

const shown = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const checked = (html: string) => [...html.matchAll(/aria-checked="true"[^>]*>([^<]+)</g)].map((m) => m[1]);

describe('each try of an agent step', () => {
  it('is one choice in plain words, start fresh (the default) or continue the session, with no rule code or field name', () => {
    const doc = exampleDoc();
    const w = doc.workflows.find((x) => x.id === doc.root)!;
    const step = w.steps.find((s): s is AgentStep => s.kind === 'agent')!;
    const fresh = renderToStaticMarkup(<EachTry wf={w.id} step={step} />);
    expect(shown(fresh)).toBe('Each try Start fresh Continue the session When a loop sends the work back here.');
    expect(checked(fresh)).toEqual(['Start fresh']);
    const kept = renderToStaticMarkup(<EachTry wf={w.id} step={{ ...step, session: 'keep' }} />);
    expect(checked(kept)).toEqual(['Continue the session']);
  });
});
