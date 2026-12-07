/**
 * ADR-0060: the run page shows the run controls in force, each in words with who set it and an
 * Undo; a control an undo put back has no Undo of its own; it never has inputs to set one.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunControls } from '../../src/runs/RunControls';

describe('the run controls in force (ADR-0060)', () => {
  it('names each control and who set it, with an Undo where one can be undone', () => {
    const html = renderToStaticMarkup(
      <RunControls
        onTalk={() => undefined}
        run={{
          rid: 'r1',
          controls: [
            { setting: 'cap|', text: 'At most 2 at once', at: '2026-12-07T11:00:00.000Z', by: 'assaf', undo: 4 },
            { setting: 'priority', text: 'Priority high', at: '2026-12-07T11:01:00.000Z' },
          ],
        }}
      />,
    );
    expect(html).toContain('aria-label="Run controls in force"');
    expect(html).toContain('<strong>At most 2 at once</strong>');
    expect(html).toContain(' · assaf');
    expect(html).toContain('<strong>Priority high</strong>');
    expect(html.match(/>Undo</g)).toHaveLength(1);
  });

  it('with none in force, has no inputs: one quiet line that opens the run\'s talk', () => {
    for (const run of [{ rid: 'r1' }, { rid: 'r1', controls: [] }]) {
      const html = renderToStaticMarkup(<RunControls run={run} onTalk={() => undefined} />);
      expect(html).toContain('Tell the orchestrator to change the pace');
      expect(html).not.toMatch(/<input|<select|<textarea|>Undo</);
    }
  });
});
