/**
 * One answer for a workflow that cannot run yet (QA phase 6, P6-1): a new workflow with no step
 * (F31) or a task not written (F32) is a to-do. The canvas status, the Problems drawer and Save
 * version quote that to-do and never call it an error; Run quotes the Registry's verdict (P13-1).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createEditor, installEditor } from '../../src/store/editor';
import { blankProject } from '../../src/store/projects';
import { runBlocker } from '../../src/runs/dialogModel';
import { statusWords } from '../../src/ui/stateWords';
import { createDiagFeed, installDiagFeed, notRunnableReason, runTodosOf } from '../../src/validate/diagnostics';
import { ValidateDrawer } from '../../src/validate/ValidateDrawer';

describe('a workflow with a to-do', () => {
  const doc = blankProject('Fresh');
  const todo = runTodosOf(doc)[0]?.text ?? '';

  it('has one to-do, in the words the to-do list uses', () => {
    expect(runTodosOf(doc).length).toBe(1);
    expect(todo).toMatch(/^Add a first step to ".+"\.$/);
    expect(notRunnableReason(doc)).toBe(todo);
  });

  it('Run quotes the Registry\'s first problem for a saved version, never "has errors" (QA P13-1)', () => {
    const said = runBlocker({ version: { n: 1, doc, verdict: { runnable: false, problems: [{ message: 'The compiler\'s words.' }] } }, workflow: doc.root });
    expect(said).toBe("v1 won't run yet: The compiler's words.");
    expect(said).not.toMatch(/error/i);
  });

  it('the canvas status counts it, and an error still wins', () => {
    expect(statusWords(0, 0, 1)).toBe('1 to-do');
    expect(statusWords(0, 2, 3)).toBe('3 to-dos · 2 warnings');
    expect(statusWords(1, 0, 1)).toBe('1 error');
    expect(statusWords(0, 0, 0)).toBe('No errors');
  });

  it('the Problems drawer counts it in its header and says nothing else is wrong, never "no problems"', () => {
    const store = createEditor(doc);
    installEditor(store);
    installDiagFeed(createDiagFeed(store));
    const html = renderToStaticMarkup(<ValidateDrawer />);
    expect(html).toContain('1 to-do before this can run');
    expect(html).toContain(todo.replace(/"/g, '&quot;'));
    expect(html).toContain(': nothing else to fix.');
    expect(html).not.toContain('No errors');
    expect(html).not.toContain('no problems');
  });
});

describe('an agent with no model of its own (QA phase 6)', () => {
  it('reads as the editor says it, never the raw word "inherit"', async () => {
    const { facts } = await import('../../src/library/LibraryList');
    const { DEFAULT_MODEL } = await import('../../src/library/content');
    const doc = blankProject('Models');
    doc.library.agents.push({ name: 'plain', description: 'p', system: 'Do it.' }, { name: 'asked', description: 'a', system: 'Do it.', model: 'inherit' }, { name: 'set', description: 's', system: 'Do it.', model: 'opus' });
    expect(facts(doc, 'agent', 'plain')[0]).toBe(DEFAULT_MODEL);
    expect(facts(doc, 'agent', 'asked')[0]).toBe(DEFAULT_MODEL);
    expect(facts(doc, 'agent', 'set')[0]).toBe('opus');
  });
});
