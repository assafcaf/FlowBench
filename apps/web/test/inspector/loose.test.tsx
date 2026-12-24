/** ADR-0068: an agent step with a done-when and a turn limit is a loose step, said in one line; nothing is stored for it. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentStep } from '@flowbench/schema';
import { Loose } from '../../src/inspector/StepDetails';
import { exampleDoc } from '../../src/store/persist';
import { looseWords } from '../../src/ui/loose';

const shown = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();

describe('a loose step', () => {
  it('says it works toward its done-when in its own order, within its turns, and whose limit that is', () => {
    const doc = exampleDoc();
    const step = doc.workflows.flatMap((w) => w.steps).find((s): s is AgentStep => s.kind === 'agent')!;
    const goal = { ...step, doneWhen: [{ text: 'The tests pass.' }] };
    expect(renderToStaticMarkup(<Loose doc={doc} step={{ ...goal, limits: {}, agent: 'nobody' }} />)).toBe('');
    expect(renderToStaticMarkup(<Loose doc={doc} step={{ ...step, doneWhen: [], limits: { maxTurns: 5 } }} />)).toBe('');
    const own = renderToStaticMarkup(<Loose doc={doc} step={{ ...goal, limits: { maxTurns: 12 } }} />);
    expect(shown(own)).toBe('Own order · ≤12 turns: works toward its Done when criteria in its own order, within 12 turns.');
    expect(looseWords({ turns: 60, from: 'agent' })).toBe("Own order · ≤60 turns: works toward its Done when criteria in its own order, within 60 turns (the agent's limit).");
  });
});
