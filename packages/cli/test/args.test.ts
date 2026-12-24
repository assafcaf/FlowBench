import { describe, expect, it } from 'vitest';
import { UsageError, parseCommand } from '../src/args.js';

const usage = (argv: string[]) => () => parseCommand(argv);

describe('parseCommand', () => {
  it('no command, help, -h → help', () => {
    for (const a of [[], ['help'], ['--help'], ['validate', '-h']]) expect(parseCommand(a)).toEqual({ cmd: 'help' });
  });

  it('validate takes one file and --json', () => {
    expect(parseCommand(['validate', 'w.json'])).toEqual({ cmd: 'validate', file: 'w.json', json: false });
    expect(parseCommand(['validate', 'w.json', '--json'])).toEqual({ cmd: 'validate', file: 'w.json', json: true });
    expect(usage(['validate'])).toThrow(/give one workflow.json/);
    expect(usage(['validate', 'a', 'b'])).toThrow(/not 2 paths/);
    expect(usage(['validate', 'a', '--out', 'x'])).toThrow(/does not take --out/);
  });

  it('--target picks targets for validate, compile, dress and diff; diff <a> --target <repo> stays a dress dry run', () => {
    expect(parseCommand(['compile', 'w.json', '--out', 'h', '--target', 'claude, codex'])).toMatchObject({ targets: ['claude', 'codex'] });
    expect(parseCommand(['validate', 'w.json', '--target', 'pi'])).toMatchObject({ targets: ['pi'] });
    expect(parseCommand(['dress', 'h', 'r', '--target', 'codex,codex'])).toMatchObject({ cmd: 'dress', targets: ['codex'] });
    expect(parseCommand(['diff', 'a', 'b', '--target', 'pi'])).toMatchObject({ cmd: 'diff', targets: ['pi'] });
    expect(parseCommand(['diff', 'a', '--target', 'repo'])).toMatchObject({ cmd: 'dress', harness: 'a', target: 'repo' });
    expect(parseCommand(['diff', 'a', '--repo', 'r', '--target', 'codex'])).toMatchObject({ cmd: 'dress', target: 'r', targets: ['codex'] });
    expect(usage(['compile', 'w.json', '--out', 'h', '--target', 'gemini'])).toThrow(/"gemini" is not a target/);
    expect(usage(['undress', 'r', '--target', 'pi'])).toThrow(/does not take --target/);
  });

  it('--way-of-working goes with validate, compile, dress and diff only', () => {
    expect(parseCommand(['compile', 'w.json', '--out', 'h', '--way-of-working'])).toMatchObject({ cmd: 'compile', way: true });
    expect(parseCommand(['compile', 'w.json', '--out', 'h'])).not.toHaveProperty('way');
    expect(parseCommand(['dress', 'w.json', 'r', '--way-of-working'])).toMatchObject({ cmd: 'dress', way: true });
    expect(parseCommand(['diff', 'a', 'b', '--way-of-working'])).toMatchObject({ cmd: 'diff', way: true });
    expect(parseCommand(['diff', 'a', '--repo', 'r', '--way-of-working'])).toMatchObject({ cmd: 'dress', way: true });
    expect(parseCommand(['validate', 'w.json', '--way-of-working'])).toMatchObject({ cmd: 'validate', way: true });
    expect(usage(['undress', 'r', '--way-of-working'])).toThrow(/does not take --way-of-working/);
  });

  it('compile needs --out', () => {
    expect(parseCommand(['compile', 'w.json', '--out', 'h', '--force'])).toEqual({ cmd: 'compile', file: 'w.json', out: 'h', force: true, json: false });
    expect(parseCommand(['compile', 'w.json', '-o', 'h']).cmd).toBe('compile');
    expect(usage(['compile', 'w.json'])).toThrow(/needs --out/);
  });

  it('dress: harness then repo, dry run unless --apply, --set k=v', () => {
    const c = parseCommand(['dress', 'h', 'repo', '--set', 'A=1', '--set', 'B=x=y', '--allow-dirty']);
    expect(c).toEqual({ cmd: 'dress', harness: 'h', target: 'repo', apply: false, force: false, allowDirty: true, noGit: false, set: { A: '1', B: 'x=y' }, json: false });
    expect(parseCommand(['dress', 'h', 'repo', '--apply'])).toMatchObject({ apply: true });
    expect(parseCommand(['dress', 'h', 'repo', '--apply', '--dry-run'])).toMatchObject({ apply: false });
    expect(parseCommand(['dress', 'repo', '--harness', 'h'])).toMatchObject({ harness: 'h', target: 'repo' });
    expect(parseCommand(['dress', 'h', 'repo', '--use', 'tracker=linear', '--set', 'A=1'])).toMatchObject({ set: { A: '1', use_tracker: 'linear' } });
    expect(usage(['dress', 'h', 'repo', '--use', 'tracker'])).toThrow(/--use needs need=plugin/);
    expect(usage(['dress', 'h'])).toThrow(/a harness .* and a target repo/);
    expect(usage(['dress', 'h', 'r', '--set', 'novalue'])).toThrow(/--set needs name=value/);
    expect(usage(['dress', 'h', 'r', '--set', '=v'])).toThrow(/--set needs name=value/);
  });

  it('undress takes one repo', () => {
    expect(parseCommand(['undress', 'r', '--apply', '--force', '--json'])).toEqual({ cmd: 'undress', target: 'r', apply: true, force: true, allowDirty: false, noGit: false, json: true });
    expect(usage(['undress', 'r', '--set', 'a=b'])).toThrow(/does not take --set/);
  });

  it('diff takes two; diff --target is a dress dry run', () => {
    expect(parseCommand(['diff', 'a', 'b'])).toEqual({ cmd: 'diff', a: 'a', b: 'b', json: false });
    expect(parseCommand(['diff', 'a', '--target', 'r'])).toMatchObject({ cmd: 'dress', harness: 'a', target: 'r', apply: false });
    expect(usage(['diff', 'a'])).toThrow(UsageError);
  });

  it('unknown commands and options are usage errors', () => {
    expect(usage(['build'])).toThrow(/"build" is not a flowbench command/);
    expect(usage(['validate', 'w.json', '--nope'])).toThrow(UsageError);
  });
});
