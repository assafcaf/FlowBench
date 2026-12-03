import { describe, expect, it } from 'vitest';
import type { Origin, WorkflowFile } from '@flowbench/schema';
import {
  LineWriter,
  delegatedPath,
  delegatedPaths,
  canonicalJson,
  countLines,
  coversAllLines,
  frontmatter,
  paramRefs,
  portRefs,
  sha256Hex,
  sourceHash,
  substituteParams,
  yamlField,
} from '../../src/index.js';
import { must } from '../../src/fault.js';

const o = (id: string, field?: string): Origin => ({ kind: 'step', id, workflow: 'ship', ...(field ? { field } : {}) });

describe('sha256Hex', () => {
  it('matches the standard test vectors', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('é')).toBe(sha256Hex('é'));
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every level, keeps array order, drops undefined, ends with a newline', () => {
    const a = canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } });
    expect(a).toBe('{\n  "a": {\n    "d": [\n      3,\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n');
    expect(canonicalJson({ y: 1, x: 2 }, 0)).toBe('{"x":2,"y":1}');
  });
  it('sourceHash ignores layout and key order', () => {
    const f = { format: 'flowbench.workflow/v1', root: 'w', harness: { name: 'h', version: '0.1.0', description: '' },
      library: { agents: [], skills: [], rules: [], artifacts: [], scripts: [] },
      workflows: [{ id: 'w', name: 'W', description: '', steps: [], connections: [], layout: { positions: { a: { x: 1, y: 2 } } } }] } as WorkflowFile;
    const g = JSON.parse(JSON.stringify(f)) as WorkflowFile;
    must(g.workflows[0], 'g.workflows[0]').layout = { positions: { a: { x: 9, y: 9 } } };
    const reordered = { root: f.root, workflows: f.workflows, library: f.library, harness: f.harness, format: f.format } as WorkflowFile;
    expect(sourceHash(g)).toBe(sourceHash(f));
    expect(sourceHash(reordered)).toBe(sourceHash(f));
    expect(sourceHash({ ...f, root: 'x' })).not.toBe(sourceHash(f));
  });
});

describe('LineWriter', () => {
  it('tags every line, merges adjacent equal origins, and covers the file', () => {
    const w = new LineWriter();
    w.add('# Job: Plan', o('plan', 'name')).blank(o('plan', 'name')).add('line 1\nline 2\n', o('plan', 'task')).add('end', o('plan', 'name'));
    const r = w.finish();
    expect(r.content).toBe('# Job: Plan\n\nline 1\nline 2\nend\n');
    expect(r.lines).toEqual([
      { from: 1, to: 2, origin: o('plan', 'name') },
      { from: 3, to: 4, origin: o('plan', 'task') },
      { from: 5, to: 5, origin: o('plan', 'name') },
    ]);
    expect(r.sources).toEqual([o('plan', 'name'), o('plan', 'task')]);
    expect(r.sha256).toBe(sha256Hex(r.content));
    expect(coversAllLines(r.content, r.lines)).toBe(true);
    expect(countLines(r.content)).toBe(5);
  });
  it('normalises CRLF, treats "" as one blank line, and appends writers', () => {
    const a = new LineWriter().add('a\r\nb', o('x'));
    const b = new LineWriter().add('', o('y'));
    const r = a.append(b).finish();
    expect(r.content).toBe('a\nb\n\n');
    expect(coversAllLines(r.content, r.lines)).toBe(true);
    expect(new LineWriter().finish()).toMatchObject({ content: '', lines: [] });
  });
  it('detects gaps and overlaps', () => {
    expect(coversAllLines('a\nb\n', [{ from: 1, to: 1, origin: o('x') }])).toBe(false);
    expect(coversAllLines('a\nb\n', [{ from: 1, to: 2, origin: o('x') }, { from: 2, to: 2, origin: o('y') }])).toBe(false);
  });
});

describe('frontmatter', () => {
  it('keeps the given key order, skips undefined, quotes what YAML would misread', () => {
    const text = frontmatter([
      ['name', 'planner'],
      ['description', 'Plans: carefully'],
      ['model', undefined],
      ['tools', 'Read, Grep'],
      ['disable-model-invocation', true],
      ['argument-hint', '<ticket>'],
      ['skills', ['write-plan', 'b']],
    ]);
    expect(text).toBe(
      '---\nname: planner\ndescription: "Plans: carefully"\ntools: Read, Grep\ndisable-model-invocation: true\nargument-hint: <ticket>\nskills:\n  - write-plan\n  - b\n---\n',
    );
    expect(yamlField('description', 'a '.repeat(80).trim())).not.toContain('\n');
  });
});

describe('params', () => {
  it('finds param and port references', () => {
    expect(paramRefs('Run {{test_command}} then {{ base_branch }} and {{test_command}}; not {{in.plan}}')).toEqual(['test_command', 'base_branch']);
    expect(portRefs('{{in.plan}} > {{out.summary}}')).toEqual([{ dir: 'in', port: 'plan' }, { dir: 'out', port: 'summary' }]);
    expect(substituteParams('on {{base_branch}}, {{x}}', { base_branch: 'main' })).toBe('on main, {{x}}');
  });
});

describe('delegatedPath', () => {
  it('finds a body that only runs another file', () => {
    expect(delegatedPath('set -euo pipefail\nexec .pad/scripts/profile-proof.sh "$@"')).toBe('.pad/scripts/profile-proof.sh');
    expect(delegatedPath('#!/usr/bin/env bash\npython3 ./tools/check.py --strict')).toBe('tools/check.py');
    expect(delegatedPath('bash "scripts/run tests.sh"')).toBeUndefined();
    expect(delegatedPath('node scripts/lint.mjs')).toBe('scripts/lint.mjs');
  });
  it('leaves real scripts and the harness\'s own files alone', () => {
    expect(delegatedPath('set -e\nnpm test')).toBeUndefined();
    expect(delegatedPath('exec .flowbench/bin/fb.sh config x')).toBeUndefined();
    expect(delegatedPath('')).toBeUndefined();
  });
  it('finds a body that only runs several files in a row', () => {
    expect(delegatedPaths('set -e\nbash .pad/scripts/verify-signatures.sh "$@"\nbash .pad/scripts/cleanup.sh')).toEqual(['.pad/scripts/verify-signatures.sh', '.pad/scripts/cleanup.sh']);
    expect(delegatedPaths('set -e\n./a.sh\n./b.sh')).toEqual(['a.sh', 'b.sh']);
    expect(delegatedPaths('.pad/a.sh && .pad/b.sh')).toEqual(['.pad/a.sh', '.pad/b.sh']);
    expect(delegatedPaths('.pad/a.sh\nnpm test')).toBeUndefined();
    expect(delegatedPaths('.pad/a.sh\nexec .flowbench/bin/fb.sh x')).toBeUndefined();
  });
});
