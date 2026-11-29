/** Target adapters: model lookup, Bash rules, and the emitted files checked by the real tools
 *  when they are installed (codex execpolicy, shellcheck). */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { bashPrefix, modelFor } from '../../src/compile/targets/exec.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';

const SRC = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../fixtures/pad-like/workflow.targets.json', import.meta.url)), 'utf8')) as unknown;
const tree = (targets: string[]) => {
  const r = compile(SRC, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, targets });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.tree!;
};
const fileOf = (targets: string[], path: string) => tree(targets).files.find((f) => f.path === path)!.content;
const has = (bin: string) => spawnSync(bin, ['--version'], { encoding: 'utf8' }).status === 0;
const tmp = mkdtempSync(join(tmpdir(), 'fb-targets-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('models per target', () => {
  const t = (id: 'codex' | 'pi', models: Record<string, string> = {}) => ({ id, models });
  it('looks up the agent\'s own models[t], then the target map, then (Pi) the alias itself', () => {
    expect(modelFor({ model: 'sonnet', models: { codex: 'own' } }, t('codex', { sonnet: 'map' }))).toBe('own');
    expect(modelFor({ model: 'sonnet' }, t('codex', { sonnet: 'map' }))).toBe('map');
    expect(modelFor({ model: 'sonnet' }, t('codex'))).toBeUndefined();
    expect(modelFor({ model: 'sonnet' }, t('pi'))).toBe('sonnet');
    expect(modelFor({ model: 'inherit' }, t('pi'))).toBeUndefined();
  });
});

describe('Bash rules', () => {
  it('reads a command prefix, refuses wildcards inside, and tells non-Bash rules apart', () => {
    expect(bashPrefix('Bash(git diff *)')).toEqual({ tokens: ['git', 'diff'], exact: false });
    expect(bashPrefix('Bash(npm run test:*)')).toEqual({ tokens: ['npm', 'run', 'test'], exact: false });
    expect(bashPrefix('Bash(git status)')).toEqual({ tokens: ['git', 'status'], exact: true });
    expect(bashPrefix('Bash(rm -rf *.tmp)')).toBeUndefined();
    expect(bashPrefix('Bash')).toBeUndefined();
    expect(bashPrefix('Edit(.flowbench/**)')).toBeNull();
  });
});

describe('codex', () => {
  const rules = fileOf(['codex'], 'payload/codex/rules/flowbench.rules');
  it('writes prefix rules for the Bash permissions only', () => {
    expect(rules).toContain('prefix_rule(pattern=["git", "push"], decision="forbidden"');
    expect(rules).toContain('prefix_rule(pattern=["bash", ".flowbench/bin/fb.sh"], decision="allow")');
    expect(rules).not.toContain('Edit(');
  });

  it.skipIf(!has('codex'))('the rules file passes codex execpolicy check', () => {
    const f = join(tmp, 'flowbench.rules');
    writeFileSync(f, rules);
    const check = (...cmd: string[]) => JSON.parse(spawnSync('codex', ['execpolicy', 'check', '-r', f, ...cmd], { encoding: 'utf8' }).stdout) as { decision?: string };
    expect(check('git', 'push', 'origin', 'main').decision).toBe('forbidden');
    expect(check('bash', '.flowbench/bin/fb.sh', 'state', 'r1').decision).toBe('allow');
    expect(check('git', 'commit', '-m', 'x').decision).toBe('allow');
    expect(check('rm', '-rf', '/').decision).toBeUndefined();
  });

  it('marks every command and orchestrator skill explicit-only', () => {
    const paths = tree(['codex']).files.map((f) => f.path).filter((p) => p.endsWith('/agents/openai.yaml'));
    expect(paths.sort()).toEqual(['payload/agents/skills/build-run/agents/openai.yaml', 'payload/agents/skills/ship-run/agents/openai.yaml', 'payload/agents/skills/ship/agents/openai.yaml']);
    expect(fileOf(['codex'], paths[0]!)).toBe('policy:\n  allow_implicit_invocation: false\n');
  });
});

describe('launchers', () => {
  it.each([['codex']])('%s: the launcher is shellcheck-clean', (t) => {
    if (!has('shellcheck')) return;
    const f = join(tmp, `${t}-launch.sh`);
    writeFileSync(f, fileOf([t], `payload/flowbench/targets/${t}/launch.sh`));
    const r = spawnSync('shellcheck', ['-s', 'bash', '-S', 'warning', f], { encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
  });
});
