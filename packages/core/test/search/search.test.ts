import { describe, expect, it } from 'vitest';
import { buildIndex, digestOf, entriesOf, parseRerank, rerankPrompt, searchWorkflows, stem, tokens, windowOf } from '../../src/index.js';
import { padLike } from '../validate/helpers.js';
import { must } from '../../src/fault.js';

const pad = () => entriesOf(padLike(), { prefix: 'pad/', project: { id: 'pad', name: 'PAD-like' } });

describe('words', () => {
  it('stems the forms people write', () => {
    expect(new Set(['tests', 'testing', 'tested', 'test'].map(stem))).toEqual(new Set(['test']));
    expect(stem('approval')).toBe(stem('approve'));
    expect(stem('approved')).toBe(stem('approve'));
    expect(stem('reviewer')).toBe(stem('review'));
  });
  it('splits ids and camel case, drops stop words', () => {
    expect(tokens('approve-spec forEach the workflow').map((t) => t.word)).toEqual(['approve', 'spec', 'each']);
  });
  it('cuts a window around the first match', () => {
    const t = 'word '.repeat(60) + 'flaky ' + 'word '.repeat(60);
    const w = windowOf(t, new Set(['flaky']), 60);
    expect(w).toContain('flaky');
    expect(w.startsWith('…') && w.endsWith('…')).toBe(true);
  });
});

describe('digest', () => {
  it('says how it starts, its steps and its shape', () => {
    const d = digestOf(must(pad().find((e) => e.workflow === 'ship'), 'pad().find((e) => e.workflow === \'ship\')'));
    expect(d.startable).toBe(true);
    expect(d.command).toMatch(/^\//);
    expect(d.steps.some((s) => s.startsWith('Gate '))).toBe(true);
    expect(d.gates.length).toBeGreaterThan(0);
    expect(d.traits.join(' ')).toMatch(/approval gate/);
  });
  it('a nested workflow is not startable', () => {
    const d = digestOf(must(pad().find((e) => e.workflow === 'build'), 'pad().find((e) => e.workflow === \'build\')'));
    expect(d.startable).toBe(false);
    expect(d.command).toBeUndefined();
  });
});

describe('ranking', () => {
  it('finds by meaning-adjacent words and says why', () => {
    const [top] = searchWorkflows('ship a feature with human approvals', pad());
    expect(must(top, 'top').entry.workflow).toBe('ship');
    expect(must(top, 'top').reasons.length).toBeGreaterThan(0);
    expect(must(top, 'top').reasons.length).toBeLessThanOrEqual(3);
    expect(must(top, 'top').reasons.flatMap((r) => r.marks).length).toBeGreaterThan(0);
  });
  it('a synonym finds what the exact word does not', () => {
    // "sign off" is not written anywhere; the Gate is.
    const hits = searchWorkflows('sign off', pad());
    expect(hits[0]?.entry.workflow).toBe('ship');
  });
  it('the word being typed matches as a prefix', () => {
    const ix = buildIndex(pad());
    expect(ix.search('parall', { typing: true }).length).toBeGreaterThan(0);
    expect(ix.search('parall').length).toBe(0);
  });
  it('typing a name finds it first', () => {
    expect(must(searchWorkflows('build', pad())[0], 'searchWorkflows(\'build\', pad())[0]').entry.workflow).toBe('build');
  });
  it('nothing for words nobody wrote, and nothing for an empty query', () => {
    expect(searchWorkflows('kubernetes helm chart', pad())).toEqual([]);
    expect(searchWorkflows('  the a ', pad())).toEqual([]);
  });
  it('all() lists the startable ones first', () => {
    const all = buildIndex(pad()).all();
    expect(must(all[0], 'all[0]').startable).toBe(true);
    expect(all.length).toBe(padLike().workflows.length);
  });
});

describe('agent rerank', () => {
  it('the prompt lists only the candidates, by key', () => {
    const ds = pad().map(digestOf);
    const p = rerankPrompt('fix a flaky test', ds);
    expect(p).toContain('Use case: fix a flaky test');
    for (const d of ds) expect(p).toContain(`[${d.key}]`);
  });
  it('keeps only picks that name a candidate', () => {
    const r = parseRerank('Sure:\n{"picks":[{"key":"pad/ship","why":"Has a gate."},{"key":"made/up","why":"x"},{"key":"pad/ship","why":"dup"}],"none":""}', ['pad/ship', 'pad/build']);
    expect(r).toEqual({ picks: [{ key: 'pad/ship', why: 'Has a gate.' }] });
    expect(parseRerank('{"picks":[],"none":"No workflow fixes tests."}', ['a']).none).toBe('No workflow fixes tests.');
    expect(() => parseRerank('no json here', ['a'])).toThrow();
  });
});
