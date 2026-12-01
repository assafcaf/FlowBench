/** Target adapters: model lookup, Bash rules, and the emitted files checked by the real tools
 *  when they are installed (codex execpolicy, shellcheck). */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  it.each([['codex'], ['pi']])('%s: the launcher is shellcheck-clean', (t) => {
    if (!has('shellcheck')) return;
    const f = join(tmp, `${t}-launch.sh`);
    writeFileSync(f, fileOf([t], `payload/flowbench/targets/${t}/launch.sh`));
    const r = spawnSync('shellcheck', ['-s', 'bash', '-S', 'warning', f], { encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
  });
});

describe('pi guard extension', () => {
  const src = fileOf(['pi'], 'payload/pi/extensions/flowbench-guard.ts');
  const PI = '/opt/node22/lib/node_modules/@earendil-works/pi-coding-agent';
  const piDir = (() => {
    // npm is npm.cmd on Windows: run it through the shell there
    const r = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32' });
    const root = r.stdout?.trim();
    const d = root ? join(root, '@earendil-works/pi-coding-agent') : '';
    return d && existsSync(d) ? d : existsSync(PI) ? PI : undefined;
  })();

  it('embeds pi-guard.runtime.ts below its GUARD BODY line, and its head matches the emitted one', () => {
    const dir = fileURLToPath(new URL('../../src/compile/targets/', import.meta.url));
    const runtime = readFileSync(join(dir, 'pi-guard.runtime.ts'), 'utf8').replace(/\r\n/g, '\n');
    const marker = runtime.indexOf('\n', runtime.indexOf('// ──────────────── GUARD BODY'));
    const body = runtime.slice(marker + 1).trim();
    const gen = join(dir, 'pi-guard.generated.ts');
    const text =
      '// Generated from pi-guard.runtime.ts (the lines below its GUARD BODY line) by test/compile/targets.test.ts\n' +
      `// with UPDATE_GOLDEN=1. Do not edit.\nexport const GUARD_BODY: string = ${JSON.stringify(body)};\n`;
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(gen, text);
    expect(readFileSync(gen, 'utf8'), 'pi-guard.generated.ts is out of date: run UPDATE_GOLDEN=1 npx vitest run test/compile/targets.test.ts').toBe(text);
    expect(src.endsWith(body + '\n')).toBe(true);
    // the stand-ins above the marker are the types emitGuard writes
    for (const l of src.split('\n').filter((x) => /^type (Rule|Hook) =/.test(x))) expect(runtime).toContain(l);
  });

  it.skipIf(!piDir)('type-checks against the installed pi package', () => {
    const d = mkdtempSync(join(tmpdir(), 'fb-guard-'));
    mkdirSync(join(d, 'node_modules/@earendil-works'), { recursive: true });
    symlinkSync(piDir!, join(d, 'node_modules/@earendil-works/pi-coding-agent'), process.platform === 'win32' ? 'junction' : 'dir');
    symlinkSync(fileURLToPath(new URL('../../../../node_modules/@types', import.meta.url)), join(d, 'node_modules/@types'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(join(d, 'guard.ts'), src);
    writeFileSync(join(d, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: 'nodenext', moduleResolution: 'nodenext', target: 'es2022', skipLibCheck: true, types: ['node'] }, files: ['guard.ts'] }));
    const tsc = fileURLToPath(new URL('../../../../node_modules/typescript/bin/tsc', import.meta.url));
    const r = spawnSync(process.execPath, [tsc, '-p', d], { encoding: 'utf8' });
    rmSync(d, { recursive: true, force: true });
    expect(r.stdout + r.stderr).toBe('');
  });

  it('blocks deny rules, asks for ask rules (blocks them with no UI) and leaves the rest to Pi', async () => {
    const f = join(tmp, 'guard.ts');
    writeFileSync(f, src);
    const mod = (await import(pathToFileURL(f).href)) as {
      default: (pi: unknown) => void;
      RULES: { ask: unknown[] };
    };
    mod.RULES.ask.push({ tool: 'Bash', tokens: ['npm', 'publish'], exact: false, rule: 'Bash(npm publish *)' });
    const handlers: Record<string, (e: unknown, c: unknown) => Promise<{ block?: boolean; reason?: string } | undefined>> = {};
    mod.default({ on: (ev: string, h: (typeof handlers)[string]) => (handlers[ev] = h) });
    const asked: string[] = [];
    const ctx = (hasUI: boolean, yes = true) => ({ cwd: tmp, hasUI, ui: { confirm: async (_t: string, m: string) => (asked.push(m), yes) } });
    const call = (toolName: string, input: Record<string, unknown>, c = ctx(false)) => handlers.tool_call!({ toolName, input }, c);
    expect(await call('bash', { command: 'git status && git push origin main' })).toMatchObject({ block: true, reason: expect.stringContaining('Bash(git push *)') });
    expect(await call('edit', { path: '.flowbench/manifest.json' })).toMatchObject({ block: true, reason: expect.stringContaining('Edit(.flowbench/**)') });
    expect(await call('write', { path: join(tmp, '.flowbench/x.md') })).toMatchObject({ block: true });
    expect(await call('edit', { path: 'src/app.ts' })).toBeUndefined();
    expect(await call('bash', { command: 'npm test' })).toBeUndefined();
    expect(await call('bash', { command: 'npm publish --dry-run' })).toMatchObject({ block: true, reason: expect.stringContaining('nobody can be asked') });
    expect(await call('bash', { command: 'npm publish' }, ctx(true, true))).toBeUndefined();
    expect(await call('bash', { command: 'npm publish' }, ctx(true, false))).toMatchObject({ block: true });
    expect(asked).toEqual(['Allow Bash(npm publish *)?', 'Allow Bash(npm publish *)?']);
  });
});
