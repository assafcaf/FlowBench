/**
 * A problem's message is a sentence for a person; its compile rule is a field, never in the text
 * (REG75). A compiler that still writes "F31: …", and problems kept before the field existed, read
 * as the sentence alone with the rule moved to `rule`.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { WorkflowDocument } from '@flowbench/contracts';
import { SqliteRegistryStore } from '../src/index.js';
import { sentenceOf } from '../src/problems.js';
import { doc, rig } from './support.js';

/** A compiler that answers every document with one problem whose message carries its rule, as before #219. */
const prefixing = () => {
  const d = { compiler: 'old compiler', calls: 0, compile: (_w: WorkflowDocument): Promise<unknown> => { d.calls++; return Promise.resolve({ runnable: false, problems: [{ message: 'F31: "Main" has no step between its Trigger and its End.' }, { message: 'Plain words.' }] }); } };
  return d;
};

describe('a problem is a sentence, its rule a field (REG75)', () => {
  it('reads a rule-prefixed message from the compiler as the sentence with its rule, and keeps it so (REG75)', async () => {
    const store = new SqliteRegistryStore(':memory:');
    const r = rig({ store, definitions: prefixing() });
    await r.must('project.create', { project: 'p', name: 'p', doc: doc(), note: 'first' });
    const v = await r.must('version.get', { project: 'p', version: 1 });
    expect(v.runnable).toBe(false);
    expect(v.problems).toEqual([{ message: '"Main" has no step between its Trigger and its End.', rule: 'F31' }, { message: 'Plain words.' }]);
  });

  it('reads a problem kept with its rule in the text as the sentence with its rule (REG75)', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'fb-reg75-')), 'registry.sqlite');
    const before = rig({ store: new SqliteRegistryStore(file), definitions: prefixing() });
    await before.must('project.create', { project: 'p', name: 'p', doc: doc(), note: 'first' });
    before.store.close();
    // as a store written before #219 holds it: the rule in the message
    const db = new Database(file);
    db.prepare('UPDATE versions SET compiled = ? WHERE project = ? AND version = 1').run(JSON.stringify({ runnable: false, problems: [{ message: 'C22: Its reject goes nowhere.' }] }), 'p');
    db.close();
    const r = rig({ store: new SqliteRegistryStore(file), ids: 'later-' });
    expect((await r.must('version.get', { project: 'p', version: 1 })).problems).toEqual([{ message: 'Its reject goes nowhere.', rule: 'C22' }]);
    r.store.close();
  });

  it('moves only a leading rule id, and keeps a rule the problem already names', () => {
    expect(sentenceOf({ message: 'T10: Its hook would never run.' })).toEqual({ message: 'Its hook would never run.', rule: 'T10' });
    expect(sentenceOf({ message: 'S0: x', rule: 'S0' })).toEqual({ message: 'x', rule: 'S0' });
    expect(sentenceOf({ message: 'Step F31: not a prefix' })).toEqual({ message: 'Step F31: not a prefix' });
    expect(sentenceOf({ message: 'Retry: soon' })).toEqual({ message: 'Retry: soon' });
  });
});
