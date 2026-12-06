/**
 * Export → import round trip (tech lead, after (q)): Download .json read back is the same harness
 * (the same compiled hash), and importing it into a project that already holds the same Library
 * adds its workflows unchanged, with no clash and no duplicate entry.
 */
import { describe, expect, it } from 'vitest';
import { importClashes, importWorkflows } from '@flowbench/core';
import { docText, exampleDoc, readFile } from '../../src/store/persist';
import { blankProject } from '../../src/store/projects';
import { compileDoc } from '../../src/preview/compile';

async function roundTrip(text: string) {
  const r = await readFile(new File([text], 'exported.workflow.json', { type: 'application/json' }));
  if (!r.ok) throw new Error(`The exported file was not read back: ${r.message}`);
  return r;
}

describe('export and import', () => {
  it('a downloaded project read back as a new project compiles to the same harness hash', async () => {
    const doc = exampleDoc();
    const r = await roundTrip(docText(doc));
    expect(r.problems).toBe(0);
    expect(r.doc).toEqual(doc);
    const hash = compileDoc(doc).tree?.hash;
    expect(hash).toBeDefined();
    expect(compileDoc(r.doc).tree?.hash).toBe(hash);
  });

  it('imported into a project that holds the same Library: no clash, no duplicate, the workflows as exported', async () => {
    const doc = exampleDoc();
    const { doc: back } = await roundTrip(docText(doc));
    const here = blankProject('Elsewhere');
    here.library = structuredClone(doc.library);
    here.params = structuredClone(doc.params);
    expect(importClashes(here, back)).toEqual([]);
    const r = importWorkflows(here, back, new Map());
    expect(r.added).toEqual([]);
    expect(r.renamed).toEqual([]);
    expect(r.file.library).toEqual(doc.library);
    expect(r.file.workflows.slice(here.workflows.length)).toEqual([doc.workflows.find((w) => w.id === doc.root), ...doc.workflows.filter((w) => w.id !== doc.root)]);
  });
});
