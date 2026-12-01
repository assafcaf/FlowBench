/** Characterization of the naming helpers the app and the MCP tools shared as copies. */
import { describe, expect, it } from 'vitest';
import { portFor, portify, slugify, titleCase, uniqueName } from '../../src/index.js';

describe('slugify', () => {
  it('lower-cases, dashes and trims', () => {
    expect(slugify('Write the Plan!')).toBe('write-the-plan');
    expect(slugify('  --a__b--  ')).toBe('a-b');
    expect(slugify('Ünïcode name')).toBe('n-code-name');
  });
  it('starts with a letter, using the fallback', () => {
    expect(slugify('42 tests', 'step')).toBe('step-42-tests');
    expect(slugify('', 'flow')).toBe('flow');
    expect(slugify('!!!')).toBe('item');
  });
  it('is at most 48 characters and never ends in a dash', () => {
    const s = slugify(`${'a'.repeat(47)} b`);
    expect(s).toBe('a'.repeat(47));
    expect(slugify('x'.repeat(60))).toHaveLength(48);
  });
});

describe('portify', () => {
  it('uses underscores, starts with a letter, at most 32', () => {
    expect(portify('Bug report')).toBe('bug_report');
    expect(portify('bug-report')).toBe('bug_report');
    expect(portify('1st')).toBe('port_1st');
    expect(portify('', 'in')).toBe('in');
    expect(portify('y'.repeat(40))).toHaveLength(32);
  });
});

describe('uniqueName', () => {
  it('keeps a free name, numbers a taken one from 2', () => {
    expect(uniqueName('plan', ['review'])).toBe('plan');
    expect(uniqueName('plan', ['plan', 'plan-2'])).toBe('plan-3');
    expect(uniqueName('Plan', new Set(['Plan']), ' ')).toBe('Plan 2');
    expect(uniqueName('out', ['out'], '_')).toBe('out_2');
  });
});

describe('titleCase and portFor', () => {
  it('turn slugs into words and artifact names into ports', () => {
    expect(titleCase('code-reviewer')).toBe('Code reviewer');
    expect(titleCase('test_writer')).toBe('Test writer');
    expect(portFor('bug-report')).toBe('bug_report');
  });
});
