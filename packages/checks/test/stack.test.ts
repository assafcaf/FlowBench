import { describe, expect, it } from 'vitest';
import { checkPins, checkRegister, checkRuntimeFacts, ciNodeMatrix, compareExact, isExact, parseRegister, type RuntimeFacts } from '../src/stack.js';

const messages = (list: { message: string }[]): string => list.map((f) => f.message).join('\n');

describe('exact pins (TS1)', () => {
  it('knows an exact version', () => {
    for (const v of ['1.2.3', '0.0.0', '24.11.0']) expect(isExact(v)).toBe(true);
    for (const v of ['^1.2.3', '~1.2.3', '*', '>=1', '1.2', '01.2.3', '1.2.3-beta.1', 'latest']) expect(isExact(v)).toBe(false);
  });

  it('compares exact versions', () => {
    expect(compareExact('24.11.0', '24.11.0')).toBe(0);
    expect(compareExact('24.11.1', '24.11.0')).toBeGreaterThan(0);
    expect(compareExact('24.9.9', '24.11.0')).toBeLessThan(0);
  });

  it('refuses ranges, and internal packages pinned to anything but their own version', () => {
    const internal = new Map([['@x/contracts', '0.1.0']]);
    expect(checkPins('p', { zod: '4.6.7', '@x/contracts': '0.1.0' }, internal)).toEqual([]);
    const out = checkPins('p', { zod: '^4.6.7', '@x/contracts': '*' }, internal);
    expect(messages(out)).toMatch(/zod to "\^4\.6\.7", a range/);
    expect(messages(out)).toMatch(/@x\/contracts to "\*"\. Pin it to its own version, "0\.1\.0"/);
  });
});

describe('the stack register (TS2)', () => {
  const md = ['# Stack', '', '| Package | Version | Why |', '|---|---|---|', '| `zod` | `4.6.7` | proofs |', '| `node` | `24.11.0` | runtime |', '| not a row | x | y |'].join('\n');

  it('reads rows whose first cells are a code name and version', () => {
    expect(parseRegister(md)).toEqual([
      { name: 'zod', version: '4.6.7' },
      { name: 'node', version: '24.11.0' },
    ]);
  });

  it('passes when every pin has its row', () => {
    expect(checkRegister(new Map([['zod', '4.6.7']]), parseRegister(md), ['node'])).toEqual([]);
  });

  it('names a missing row, a stale version, a row nothing pins, and a duplicate', () => {
    const rows = [...parseRegister(md), { name: 'left-pad', version: '1.0.0' }, { name: 'zod', version: '4.6.7' }];
    const out = messages(checkRegister(new Map([['zod', '4.7.0'], ['vitest', '5.1.2']]), rows, ['node']));
    expect(out).toMatch(/no row for vitest 5\.1\.2/);
    expect(out).toMatch(/lists zod at 4\.6\.7, but it is pinned at 4\.7\.0/);
    expect(out).toMatch(/lists left-pad, which nothing pins/);
    expect(out).toMatch(/lists zod twice/);
  });
});

describe('one minimum Node (TS3)', () => {
  const good: RuntimeFacts = {
    minimum: '24.11.0',
    engines: new Map([
      ['package.json', '>=24.11.0'],
      ['packages/engine/package.json', '>=24.11.0'],
    ]),
    nvmrc: '24.23.0\n',
    ciNodes: ['24.11.0', '26.14.0'],
    registerNode: '24.11.0',
  };

  it('passes when every place agrees', () => {
    expect(checkRuntimeFacts(good)).toEqual([]);
  });

  it('names each place that disagrees', () => {
    const out = messages(
      checkRuntimeFacts({
        ...good,
        engines: new Map([
          ['package.json', '>=20'],
          ['packages/engine/package.json', undefined],
        ]),
        nvmrc: '22.12.0',
        ciNodes: ['22', '24.11.1'],
        registerNode: undefined,
      }),
    );
    expect(out).toMatch(/engines\.node ">=20"/);
    expect(out).toMatch(/engines\.node missing/);
    expect(out).toMatch(/says 22\.12\.0, older than the minimum/);
    expect(out).toMatch(/runs Node "22"/);
    expect(out).toMatch(/does not run the minimum Node 24\.11\.0/);
    expect(out).toMatch(/lists Node at no row/);
  });

  it('wants a .nvmrc with an exact release, and a newer Node in CI', () => {
    expect(messages(checkRuntimeFacts({ ...good, nvmrc: undefined }))).toMatch(/\.nvmrc|is missing/);
    expect(messages(checkRuntimeFacts({ ...good, nvmrc: 'lts/*' }))).toMatch(/says "lts\/\*"/);
    expect(messages(checkRuntimeFacts({ ...good, ciNodes: ['24.11.0'] }))).toMatch(/no Node newer than the minimum/);
    expect(messages(checkRuntimeFacts({ ...good, ciNodes: undefined }))).toMatch(/no "node: \[\.\.\.\]" matrix line/);
  });

  it('wants NODE_MINIMUM to be an exact release', () => {
    expect(messages(checkRuntimeFacts({ ...good, minimum: '24' }))).toMatch(/NODE_MINIMUM is "24"/);
  });
});

describe('the CI matrix line', () => {
  it('reads one node list', () => {
    expect(ciNodeMatrix("jobs:\n  matrix:\n    node: ['24.11.0', \"26.14.0\"]\n")).toEqual(['24.11.0', '26.14.0']);
  });

  it('is undefined with none, or with two', () => {
    expect(ciNodeMatrix('jobs: {}')).toBeUndefined();
    expect(ciNodeMatrix("node: ['1.0.0']\nnode: ['2.0.0']")).toBeUndefined();
  });
});
