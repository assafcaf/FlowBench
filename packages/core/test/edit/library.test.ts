/** Characterization of the Library edits the app and the MCP tools had as copies (renameEntity,
 *  removeEntity, who uses an entity). Fixture: fixtures/pad-like. */
import { describe, expect, it } from 'vitest';
import { parseWorkflow, type WorkflowFile } from '@flowbench/schema';
import { baseOf, runPlan, COLLECTION, ENTITY_KINDS, entitiesOf, findEntity, libraryUsersOf, removeEntity, renameEntity, setBase, usagesOf, validate } from '../../src/index.js';
import { padLike } from '../validate/helpers.js';
import { must } from '../../src/fault.js';

const errors = (d: WorkflowFile) => validate(d).filter((x) => x.level === 'error');
const where = (d: WorkflowFile, kind: Parameters<typeof usagesOf>[1], name: string) => usagesOf(d, kind, name).map((u) => `${u.workflow}›${u.step}:${u.via}${u.direct ? '' : ' (indirect)'}`);

describe('collections', () => {
  it('one key per kind; plugins may be absent', () => {
    expect(ENTITY_KINDS.map((k) => COLLECTION[k])).toEqual(['agents', 'skills', 'rules', 'artifacts', 'scripts', 'plugins']);
    const d = padLike();
    delete d.library.plugins;
    expect(entitiesOf(d, 'plugin')).toEqual([]);
    expect(findEntity(d, 'agent', 'planner')?.name).toBe('planner');
    expect(findEntity(d, 'agent', 'nobody')).toBeUndefined();
  });
});

describe('renameEntity', () => {
  it('renames every reference, so the file stays valid', () => {
    const d = padLike();
    renameEntity(d, 'agent', 'owner', 'builder');
    renameEntity(d, 'skill', 'write-plan', 'planning');
    renameEntity(d, 'rule', 'tests-first', 'test-first');
    renameEntity(d, 'artifact', 'summary', 'digest');
    renameEntity(d, 'script', 'no-main-branch', 'guard');
    renameEntity(d, 'script', 'spec-lint', 'lint-spec');
    expect(errors(d)).toEqual([]);
    const L = d.library;
    expect(L.rules.find((r) => r.name === 'test-first')?.appliesTo).toEqual(['builder']);
    expect(L.rules.find((r) => r.name === 'no-main-push')?.check).toBe('guard');
    expect(L.agents.find((a) => a.name === 'builder')?.hooks?.map((h) => h.script)).toEqual(['guard']);
    expect(L.agents.find((a) => a.name === 'builder')?.rules).toEqual(['test-first']);
    expect(L.agents.find((a) => a.name === 'planner')?.skills).toEqual(['planning']);
    expect(L.artifacts.find((a) => a.name === 'spec')?.validator).toBe('lint-spec');
    const ship = must(d.workflows.find((w) => w.id === 'ship'), 'd.workflows.find((w) => w.id === \'ship\')');
    expect(ship.steps.find((s) => s.id === 'approve-change')?.reads).toEqual(['digest']);
  });

  it('renames plugins on agents; does nothing for the same name or an unknown one', () => {
    const d = padLike();
    d.library.plugins = [{ name: 'tracker', description: '', servers: [] }];
    must(d.library.agents[0], 'd.library.agents[0]').plugins = ['tracker'];
    renameEntity(d, 'plugin', 'tracker', 'issues');
    expect(must(d.library.agents[0], 'd.library.agents[0]').plugins).toEqual(['issues']);
    const before = JSON.stringify(d);
    renameEntity(d, 'agent', 'planner', 'planner');
    renameEntity(d, 'agent', 'nobody', 'someone');
    expect(JSON.stringify(d)).toBe(before);
  });
});

describe('removeEntity', () => {
  it('removes the entry, leaves references (they become errors)', () => {
    const d = padLike();
    removeEntity(d, 'agent', 'planner');
    expect(d.library.agents.map((a) => a.name)).toEqual(['spec-writer', 'test-designer', 'owner']);
    expect(errors(d).map((e) => e.rule)).toContain('F1');
  });
  it('drops the plugins key with the last plugin', () => {
    const d = padLike();
    d.library.plugins = [{ name: 'a', description: '', servers: [] }, { name: 'b', description: '', servers: [] }];
    removeEntity(d, 'plugin', 'a');
    expect(d.library.plugins.map((p) => p.name)).toEqual(['b']);
    removeEntity(d, 'plugin', 'b');
    expect('plugins' in d.library).toBe(false);
  });
});

describe('usagesOf (blocks)', () => {
  it('direct uses and uses through the block\'s agent', () => {
    const d = padLike();
    expect(where(d, 'agent', 'planner')).toEqual(['ship›plan:runs it']);
    expect(where(d, 'skill', 'write-plan')).toEqual(['ship›plan:through planner (indirect)']);
    expect(where(d, 'rule', 'tests-first')).toEqual(['build›implement:through owner (indirect)']);
    expect(where(d, 'script', 'run-tests')).toEqual(['build›run-tests:runs it']);
    expect(where(d, 'script', 'spec-lint')).toEqual([]);
  });
  it('a rule for every agent is used by every agent step', () => {
    expect(where(padLike(), 'rule', 'no-main-push')).toEqual([
      'ship›spec:applies to every agent (indirect)',
      'ship›plan:applies to every agent (indirect)',
      'build›write-tests:applies to every agent (indirect)',
      'build›implement:applies to every agent (indirect)',
    ]);
  });
  it('a skill or rule added on the block wins over the agent\'s', () => {
    const d = padLike();
    const plan = must(must(d.workflows[0], 'd.workflows[0]').steps.find((s) => s.id === 'plan'), 'd.workflows[0].steps.find((s) => s.id === \'plan\')');
    if (plan.kind === 'agent') plan.skills = ['write-plan'];
    expect(where(d, 'skill', 'write-plan')).toEqual(['ship›plan:added here']);
  });
  it('artifacts: writes before reads before context', () => {
    const w = where(padLike(), 'artifact', 'summary');
    expect(w).toContain('ship›summarize:writes summary');
    expect(w).toContain('ship›approve-change:context');
  });
  it('plugins through the agent', () => {
    const d = padLike();
    d.library.plugins = [{ name: 'tracker', description: '', servers: [] }];
    must(d.library.agents.find((a) => a.name === 'planner'), 'd.library.agents.find((a) => a.name === \'planner\')').plugins = ['tracker'];
    expect(where(d, 'plugin', 'tracker')).toEqual(['ship›plan:through planner (indirect)']);
  });
});

describe('libraryUsersOf', () => {
  it('agents, rules and artifact types that name an entity', () => {
    const d = padLike();
    expect(libraryUsersOf(d, 'skill', 'write-plan')).toEqual([{ kind: 'agent', name: 'planner' }]);
    expect(libraryUsersOf(d, 'agent', 'owner')).toEqual([{ kind: 'rule', name: 'tests-first' }]);
    expect(libraryUsersOf(d, 'script', 'no-main-branch')).toEqual([
      { kind: 'agent', name: 'owner' },
      { kind: 'rule', name: 'no-main-push' },
    ]);
    expect(libraryUsersOf(d, 'script', 'spec-lint')).toEqual([{ kind: 'artifact', name: 'spec' }]);
    expect(libraryUsersOf(d, 'rule', 'no-main-push')).toEqual([]);
  });
});

describe('where a copy came from (library.from)', () => {
  const H1 = `sha256:${'1'.repeat(64)}`;
  const H2 = `sha256:${'2'.repeat(64)}`;

  it('is recorded per collection, follows a rename, goes with a delete, and leaves no empty keys', () => {
    const d = padLike();
    expect(d.library.from).toBeUndefined();
    setBase(d, 'agent', 'planner', { version: 1, hash: H1 });
    setBase(d, 'skill', 'write-plan', { version: 3, hash: H2 });
    expect(baseOf(d, 'agent', 'planner')).toEqual({ version: 1, hash: H1 });
    renameEntity(d, 'agent', 'planner', 'architect');
    expect(baseOf(d, 'agent', 'planner')).toBeUndefined();
    expect(baseOf(d, 'agent', 'architect')).toEqual({ version: 1, hash: H1 });
    removeEntity(d, 'agent', 'architect');
    expect(d.library.from).toEqual({ skills: { 'write-plan': { version: 3, hash: H2 } } });
    setBase(d, 'skill', 'write-plan', undefined);
    expect(d.library.from).toBeUndefined();
  });

  it('the file with it still parses, validates and is not a change to any entity', () => {
    const d = padLike();
    const before = structuredClone(d.library.agents);
    setBase(d, 'agent', 'planner', { version: 2, hash: H1 });
    expect(parseWorkflow(d).ok).toBe(true);
    expect(errors(d)).toEqual([]);
    expect(d.library.agents).toEqual(before);
  });

  it('a stale entry (hand-edited, MCP, CLI) is ignored: no finding, and the file still compiles to a run plan', () => {
    const d = padLike();
    const before = validate(d).map((x) => x.rule);
    // names an agent the file does not have, and a hash no Library holds
    d.library.from = { agents: { ghost: { version: 9, hash: H1 } }, skills: { 'write-plan': { version: 1, hash: H2 } } };
    expect(validate(d).map((x) => x.rule)).toEqual(before);
    expect(runPlan(d).ok).toBe(true);
    expect(baseOf(d, 'agent', 'ghost')).toEqual({ version: 9, hash: H1 });
  });

  it('a hash that is not a content hash is refused by the schema', () => {
    const d = padLike();
    d.library.from = { agents: { planner: { version: 1, hash: 'v1' } } };
    expect(parseWorkflow(d).ok).toBe(false);
  });
});
