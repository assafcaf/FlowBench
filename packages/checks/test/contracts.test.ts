import { describe, expect, it } from 'vitest';
import { ENGINE_API_CONTRACT, contractShapes, mustUnderstand, type ContractShape, type Json } from '@flowbench/contracts';
import { z } from 'zod';
import { checkChangesKept, checkContracts, majorOnly, versionFromChanges, checkRequestDirections, checkVersionRule, compareContract, readShapes, REQUEST_DOORS, versionOf, writeShapes, type ContractsInput } from '../src/contracts.js';

const js = (s: z.ZodType): Json => {
  const shape = readShapes(JSON.stringify({ f: { version: null, schemas: { s: z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) } } }));
  const out = shape?.['f']?.schemas['s'];
  if (out === undefined) throw new Error('not a shape');
  return out;
};
const contract = (version: string | null, schemas: Record<string, z.ZodType>): ContractShape => ({ version, schemas: Object.fromEntries(Object.entries(schemas).map(([k, v]) => [k, js(v)])) });
const kinds = (a: ContractShape, b: ContractShape): string[] => compareContract(a, b).map((c) => `${c.kind}: ${c.what}`);

const Agent = z.strictObject({ target: z.string(), harnesses: z.array(z.string()) });
const A = z.strictObject({ type: z.literal('A') });
const B = z.strictObject({ type: z.literal('B'), n: z.number() });
const C = z.strictObject({ type: z.literal('C') });
const Event = (withC = false) => (withC ? z.discriminatedUnion('type', [A, B, C]) : z.discriminatedUnion('type', [A, B])).meta({ open: true });

describe('compareContract (ADR-0055): what an older reader accepts', () => {
  it('a new optional field, a new shape and a new event type of an open union are additive', () => {
    const before = contract('engine-api/1.6', { Agent, Event: Event() });
    const after = contract('engine-api/1.6', { Agent: Agent.extend({ signIn: z.array(z.string()).optional() }), Event: Event(true), Fresh: z.string() });
    expect(kinds(before, after)).toEqual(['additive: Agent.signIn is a new optional field', 'additive: Event has a new option type="C", which older readers skip', 'additive: Fresh is new']);
  });

  it('an answer: a removed, no longer required or retyped field, a new closed option or enum value, a new bound and a removed shape are breaking', () => {
    const before = contract('x/1.0', { Agent, Opt: z.strictObject({ o: z.string().optional(), r: z.string() }), Closed: z.union([z.strictObject({ k: z.literal('a') })]), E: z.enum(['a']), S: z.string(), Gone: z.string() });
    const after = contract('x/1.0', {
      Agent: z.strictObject({ target: z.number(), extra: z.string() }),
      Opt: z.strictObject({ o: z.string(), r: z.string().optional() }),
      Closed: z.union([z.strictObject({ k: z.literal('a') }), z.strictObject({ k: z.literal('b') })]),
      E: z.enum(['a', 'b']),
      S: z.string().max(3),
    });
    const found = kinds(before, after);
    expect(found.filter((f) => f.startsWith('breaking'))).toEqual(
      expect.arrayContaining([
        'breaking: Agent.harnesses was removed',
        'breaking: Agent.target changed its type',
        'breaking: Opt.r is no longer required',
        'breaking: Closed has a new option k="b", which older readers refuse',
        'breaking: E may be "b", which older readers refuse',
        'breaking: S changed its maxLength',
        'breaking: Gone was removed',
      ]),
    );
    // what a tolerant reader takes in its stride: a new field (it drops it), a field now always sent
    expect(found.filter((f) => f.startsWith('additive')).sort()).toEqual(['additive: Agent.extra is a new field, which older readers drop', 'additive: Opt.o is always sent']);
  });

  it('a new option of a union that is not marked open is breaking for an answer', () => {
    const closed = (n: number) => contract('x/1.0', { U: z.discriminatedUnion('type', [z.strictObject({ type: z.literal('A') }), ...(n > 1 ? [z.strictObject({ type: z.literal('B') })] : [])]) });
    expect(kinds(closed(1), closed(2))).toEqual(['breaking: U has a new option type="B", which older readers refuse']);
  });

  it('an answer that sends less (an enum value, a union option, even of an open union) is additive', () => {
    expect(kinds(contract('x/1.0', { E: Event() }), contract('x/1.0', { E: z.discriminatedUnion('type', [z.strictObject({ type: z.literal('A') })]).meta({ open: true }) }))).toEqual(['additive: E no longer sends type="B"']);
    expect(kinds(contract('x/1.0', { E: z.enum(['a', 'b']) }), contract('x/1.0', { E: z.enum(['a']) }))).toEqual(['additive: E is no longer "b"']);
  });

  it('a command (marked so) may accept more: a field it no longer requires, a new optional field, a new value or option', () => {
    const cmd = <S extends z.ZodType>(x: S) => x.meta({ direction: 'command' });
    const before = contract('registry/1.1', { Create: cmd(z.strictObject({ project: z.string(), name: z.string(), how: z.enum(['a']) })), Call: cmd(z.discriminatedUnion('op', [z.strictObject({ op: z.literal('a') })])) });
    const after = contract('registry/1.1', {
      Create: cmd(z.strictObject({ project: z.string().optional(), name: z.string(), how: z.enum(['a', 'b']), note: z.string().optional() })),
      Call: cmd(z.discriminatedUnion('op', [z.strictObject({ op: z.literal('a') }), z.strictObject({ op: z.literal('b') })])),
    });
    expect(kinds(before, after).sort()).toEqual(['additive: Call accepts a new option op="b"', 'additive: Create.how accepts "b" too', 'additive: Create.note is a new optional field', 'additive: Create.project may be left out']);
  });

  it('a command may not ask for more or accept less: a new or newly required field, a removed field, a value or option it no longer accepts', () => {
    const cmd = <S extends z.ZodType>(x: S) => x.meta({ direction: 'command' });
    const before = contract('x/1.0', { C: cmd(z.strictObject({ a: z.string(), o: z.string().optional(), how: z.enum(['a', 'b']) })), U: cmd(z.discriminatedUnion('op', [z.strictObject({ op: z.literal('a') }), z.strictObject({ op: z.literal('b') })])) });
    const after = contract('x/1.0', { C: cmd(z.strictObject({ o: z.string(), how: z.enum(['a']), r: z.string() })), U: cmd(z.discriminatedUnion('op', [z.strictObject({ op: z.literal('a') })])) });
    expect(kinds(before, after).sort()).toEqual(['breaking: C.a was removed', 'breaking: C.how no longer accepts "b"', 'breaking: C.o became required', 'breaking: C.r is a new required field', 'breaking: U no longer accepts op="b"']);
  });

  it('a version constant opened to a pattern its old value matches (sameMajor) is additive; another pattern is breaking', () => {
    const before = contract('import/0', { Run: z.strictObject({ type: z.literal('RunImported'), contract: z.literal('import/0') }) });
    const open = contract('import/0.1', { Run: z.strictObject({ type: z.literal('RunImported'), contract: z.string().regex(/^import\/0(?:\.\d+)?$/) }) });
    const other = contract('import/0.1', { Run: z.strictObject({ type: z.literal('RunImported'), contract: z.string().regex(/^import\/1(?:\.\d+)?$/) }) });
    expect(kinds(before, open)).toEqual([String.raw`additive: Run.contract accepts more than "import/0" (^import\/0(?:\.\d+)?$)`]);
    expect(checkVersionRule('imported.ts', before, open)).toEqual([]);
    expect(kinds(before, other)).toEqual(['breaking: Run.contract changed its value']);
  });

  it('a union option whose version constant was opened to its major is the same option, compared field by field', () => {
    const run = (contract: z.ZodType) => z.discriminatedUnion('type', [z.strictObject({ type: z.literal('RunImported'), contract }), z.strictObject({ type: z.literal('ImportedEnd') })]);
    const before = contract('import/0', { Body: run(z.literal('import/0')) });
    const after = contract('import/0.1', { Body: run(z.string().regex(/^import\/0(?:\.\d+)?$/)) });
    expect(kinds(before, after)).toEqual([String.raw`additive: Body(contract="import/0",type="RunImported").contract accepts more than "import/0" (^import\/0(?:\.\d+)?$)`]);
    expect(checkVersionRule('imported.ts', before, after)).toEqual([]);
    // a constant changed to another constant is not the same option
    expect(kinds(before, contract('import/0', { Body: run(z.literal('import/9')) }))).toEqual(['additive: Body no longer sends contract="import/0",type="RunImported"', 'breaking: Body has a new option contract="import/9",type="RunImported", which older readers refuse']);
  });

  it('an answer made optional says how to mark a command, so a command that loosens is not taken for a break', () => {
    const f = checkVersionRule('registry.ts', contract('registry/1.1', { C: z.strictObject({ p: z.string() }) }), contract('registry/1.2', { C: z.strictObject({ p: z.string().optional() }) }));
    expect(f).toHaveLength(1);
    expect(f[0]?.message).toContain(".meta({ direction: 'command' })");
  });

  it('a new optional constant on an option is a new optional field of that option, not a new option (engine/1.2 folderName)', () => {
    const started = (more: boolean) => contract('x/1.0', { E: z.discriminatedUnion('type', [z.strictObject({ type: z.literal('A'), layout: z.literal(2).optional(), ...(more ? { folderName: z.literal('hashed').optional() } : {}) })]).meta({ open: true }) });
    expect(kinds(started(false), started(true))).toEqual(['additive: E(type="A").folderName is a new optional field']);
  });

  it('a new value of a must-understand field is additive; a lost value or another type is not (ADR-0055 item 1)', () => {
    const refuse = (v: string) => `newer (${v})`;
    const before = contract('x/1.0', { R: z.strictObject({ layout: z.literal(2).optional() }) });
    expect(kinds(before, contract('x/1.0', { R: z.strictObject({ layout: mustUnderstand([2, 3], refuse).optional() }) }))).toEqual(['additive: R.layout has a new value 3, which older readers refuse by name (must-understand)']);
    expect(kinds(before, contract('x/1.0', { R: z.strictObject({ layout: mustUnderstand([3], refuse).optional() }) })).every((k) => k.startsWith('breaking'))).toBe(true);
    expect(kinds(before, contract('x/1.0', { R: z.strictObject({ layout: mustUnderstand(['2', '3'], refuse).optional() }) })).every((k) => k.startsWith('breaking'))).toBe(true);
    // without the marker, a new value is breaking as before
    expect(kinds(before, contract('x/1.0', { R: z.strictObject({ layout: z.literal([2, 3]).optional() }) })).every((k) => k.startsWith('breaking'))).toBe(true);
  });

  it('a description is not a change; the same shapes are no change', () => {
    expect(kinds(contract('x/1.0', { S: z.string() }), contract('x/1.0', { S: z.string().describe('words') }))).toEqual([]);
    expect(kinds(contract('x/1.0', { Agent }), contract('x/1.0', { Agent }))).toEqual([]);
  });
});

describe('checkVersionRule: the version follows the change', () => {
  const v16 = contract('engine-api/1.6', { Agent });
  const added = (v: string) => contract(v, { Agent: Agent.extend({ signIn: z.array(z.string()).optional() }) });
  const broke = (v: string) => contract(v, { Agent: z.strictObject({ target: z.string() }) });

  it('an addition that keeps its version is a finding that names the next minor; a minor or major bump is clean', () => {
    const f = checkVersionRule('packages/contracts/src/engine-api.ts', v16, added('engine-api/1.6'));
    expect(f).toHaveLength(1);
    expect(f[0]?.message).toMatch(/adds to engine-api\/1\.6 \(Agent\.signIn is a new optional field\) but keeps its version\. Add a change file, packages\/contracts\/changes\/engine-api\/1\/<what-changed>\.md/);
    expect(checkVersionRule('w', v16, added('engine-api/1.7'))).toEqual([]);
    expect(checkVersionRule('w', v16, added('engine-api/2.0'))).toEqual([]);
  });

  it('a breaking change within the same major is a finding that names the next major, even with a minor bump', () => {
    const f = checkVersionRule('w', v16, broke('engine-api/1.7'));
    expect(f[0]?.message).toMatch(/older readers refuse \(Agent\.harnesses was removed\).*open the major engine-api\/2\.0: add packages\/contracts\/changes\/engine-api\/2\/major\.md/);
    expect(checkVersionRule('w', v16, broke('engine-api/2.0'))).toEqual([]);
  });

  it('a new file, a shared file, no change, or a renamed service gives no finding; a version not in the form is one', () => {
    expect(checkVersionRule('w', undefined, added('engine-api/1.6'))).toEqual([]);
    expect(checkVersionRule('w', contract(null, { Agent }), contract(null, { Agent: z.string() }))).toEqual([]);
    expect(checkVersionRule('w', v16, contract('engine-api/1.6', { Agent }))).toEqual([]);
    expect(checkVersionRule('w', v16, added('engine/1.0'))).toEqual([]);
    expect(checkVersionRule('w', contract(null, { Agent }), added('engine-api/1.6'))).toEqual([]);
    expect(checkVersionRule('w', v16, added('nonsense'))[0]?.message).toMatch(/not <service>\/<major>\.<minor>/);
  });

  it('reads a version with or without a minor', () => {
    expect(versionOf('import/0')).toEqual({ service: 'import', major: 0, minor: 0 });
    expect(versionOf('gateway/1.4')).toEqual({ service: 'gateway', major: 1, minor: 4 });
    expect(versionOf('1.4')).toBeUndefined();
  });
});

describe('checkContracts: the kept file, the listed files and main', () => {
  const now = contractShapes();
  const base: ContractsInput = { now, sources: ['engine.ts', 'index.ts'], listed: ['engine.ts'], notContracts: ['index.ts'], kept: writeShapes(now), base: { absent: true } };

  it('is clean when the kept file is fresh, every file is listed and main has none yet', () => {
    expect(checkContracts(base)).toEqual([]);
  });

  it('a file left out of CONTRACT_FILES, a stale or missing shapes file, and a main that cannot be read are findings', () => {
    expect(checkContracts({ ...base, sources: ['engine.ts', 'index.ts', 'new.ts'] })[0]?.message).toMatch(/not in CONTRACT_FILES/);
    expect(checkContracts({ ...base, kept: undefined })[0]?.message).toMatch(/is missing\. Run npm run contracts:shapes/);
    expect(checkContracts({ ...base, kept: '{}' })[0]?.message).toMatch(/differs from the contracts/);
    expect(checkContracts({ ...base, base: { unreadable: 'no main' } })[0]?.message).toMatch(/could not be compared with main's: no main/);
    expect(checkContracts({ ...base, base: { text: 'not json' } })[0]?.message).toMatch(/not a shapes file/);
  });

  it('compares each contract with main: the same shapes are clean, a change without a bump is a finding', () => {
    expect(checkContracts({ ...base, base: { text: writeShapes(now) } })).toEqual([]);
    const engineApi = now['engine-api.ts'];
    if (engineApi === undefined) throw new Error('engine-api.ts has no shapes');
    const { EngineAgent: _gone, ...older } = engineApi.schemas;
    const main = { ...now, 'engine-api.ts': { ...engineApi, schemas: older } };
    // main's version comes from its change files: the same files as this tree, so nothing was added
    const files = ['engine-api/1/major.md', ...Array.from({ length: Number(ENGINE_API_CONTRACT.split('.')[1]) }, (_, i) => `engine-api/1/v${String(i + 1)}.md`)];
    const f = checkContracts({ ...base, base: { text: writeShapes(main) }, changes: { now: files, base: files } });
    expect(f.map((x) => x.message)).toEqual([expect.stringMatching(/adds to engine-api\/1\.\d+ \(EngineAgent is new\) but keeps its version\. Add a change file/)]);
    // one change file more than main had: the version moved, clean
    expect(checkContracts({ ...base, base: { text: writeShapes(main) }, changes: { now: files, base: files.slice(0, -1) } })).toEqual([]);
  });

  it('a change file on main that this tree lost is a finding: a version never goes down (ADR-0055 item 7)', () => {
    const files = ['gateway/1/major.md', 'gateway/1/a.md', 'gateway/1/b.md'];
    expect(checkChangesKept(files, files)).toEqual([]);
    expect(checkChangesKept([...files, 'gateway/1/c.md'], files)).toEqual([]);
    expect(checkChangesKept(['gateway/1/major.md', 'gateway/1/a.md', 'gateway/1/b2.md'], files)).toEqual([{ rule: 'A8', where: 'packages/contracts/changes/gateway/1/b.md', message: expect.stringContaining('never removed or renamed') as string }]);
    expect(checkContracts({ ...base, changes: { now: files.slice(1), base: files } })).toEqual([]);
    expect(checkContracts({ ...base, base: { text: writeShapes(now) }, changes: { now: files.slice(1), base: files } }).map((x) => x.where)).toEqual(['packages/contracts/changes/gateway/1/major.md']);
  });

  it('a version is its highest major and that major\'s change files but major.md; two PRs that each add one make two minors', () => {
    expect(versionFromChanges('gateway', ['gateway/1/major.md', 'gateway/1/a.md', 'gateway/1/b.md', 'engine/1/x.md'])).toBe('gateway/1.2');
    expect(versionFromChanges('gateway', ['gateway/1/a.md', 'gateway/2/major.md'])).toBe('gateway/2.0');
    expect(versionFromChanges('gateway', ['gateway/1/notes.txt', 'engine/1/a.md'])).toBeUndefined();
    const main = ['gateway/1/major.md', 'gateway/1/a.md'];
    const merged = [...main, 'gateway/1/from-pr-one.md', 'gateway/1/from-pr-two.md'];
    expect(versionFromChanges('gateway', merged)).toBe('gateway/1.3');
    expect(majorOnly('gateway/1.3')).toBe('gateway/1');
    expect(majorOnly(null)).toBeNull();
  });

  it('the shapes file round-trips, and anything else is refused', () => {
    // the kept file names the major only, so two PRs that each add a change never touch the same line
    expect(readShapes(writeShapes(now))).toEqual(Object.fromEntries(Object.entries(now).map(([f, c]) => [f, { ...c, version: majorOnly(c.version) }])));
    expect(writeShapes({ 'a.ts': { version: null, schemas: {} } })).toBe('{\n  "a.ts": {\n    "version": null,\n    "schemas": {}\n  }\n}\n');
    for (const bad of ['[]', 'null', '{"a":1}', '{"a":{"version":1,"schemas":{}}}', '{"a":{"version":null,"schemas":[]}}', '{"a":{"version":null}}']) expect(readShapes(bad)).toBeUndefined();
  });
});

describe('every shape a service reads strictly at its door is a command (ADR-0055)', () => {
  const shapes = { 'x.ts': contract('x/1.0', { Ask: z.strictObject({ a: z.string() }), Told: z.strictObject({ a: z.string() }).meta({ direction: 'command' }), Reply: z.strictObject({ r: z.string() }) }) };

  it('names an unmarked request shape once, at its first strict read; marked ones and other names pass', () => {
    const doors = [{ path: 'packages/x/src/http.ts', text: 'const a = check(Ask, body.json);\nconst b = check(Told, body.json);\nconst c = Ask.safeParse(raw);\nconst d = check(Local, body.json);\nconst e = readAnswer(Reply, json);' }];
    expect(checkRequestDirections(doors, shapes)).toEqual([{ rule: 'A8', where: 'packages/x/src/http.ts:1', message: expect.stringContaining("reads Ask strictly, as what the service is asked, but Ask is not marked a command. Add .meta({ direction: 'command' })") as string }]);
  });

  it('the doors are the services\' HTTP routes, the live stream and the worker channel', () => {
    expect(['packages/engine-server/src/http.ts', 'packages/gateway/src/live.ts', 'packages/engine-server/src/channel.ts', 'packages/gateway/src/engine.ts', 'packages/gateway/src/http/x.ts'].filter(REQUEST_DOORS)).toEqual([
      'packages/engine-server/src/http.ts',
      'packages/gateway/src/live.ts',
      'packages/engine-server/src/channel.ts',
    ]);
  });
});
