/** Every CLI line the app shows is parsed by the CLI's own argument parser (packages/cli/src/args.ts),
 *  so a wrong flag, a missing --apply or an `npx flowbench` fails here, not in someone's repo. */
import { describe, expect, it } from 'vitest';
import { parseCommand } from '../../../../packages/cli/src/args';
import { CLI, PREFLIGHT, SETUP, applySequence, commandFor, harnessDir, shellQuote, unzipCommand } from '../../src/export/commands';
import { zipBase, zipName } from '../../src/export/zip';

/** A small POSIX word splitter (single and double quotes, backslash in double quotes). */
function words(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'") {
      const j = line.indexOf("'", i + 1);
      cur += line.slice(i + 1, j);
      i = j;
      has = true;
    } else if (c === '"') {
      let j = i + 1;
      for (; line[j] !== '"'; j++) cur += line[j] === '\\' ? line[++j] : line[j];
      i = j;
      has = true;
    } else if (c === '\\') {
      cur += line[++i];
      has = true;
    } else if (c === ' ') {
      if (has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

/** The argv the CLI receives from a copied line (the invocation and any redirect removed). */
function argvOf(text: string): string[] {
  expect(text.startsWith(CLI + ' ')).toBe(true);
  return words(text.slice(CLI.length + 1).replace(/ > \S+$/, ''));
}

describe('commands', () => {
  const harness = harnessDir(zipBase('ship', '0.1.0'));

  it('never uses npx (flowbench on npm is an unrelated package)', () => {
    for (const t of [CLI, SETUP, commandFor('dress', { harness }).text, commandFor('undress').text]) expect(t).not.toMatch(/\bnpx\b/);
    expect(CLI).toBe('node "$FLOWBENCH/packages/cli/dist/cli.js"');
  });

  it('the dry run parses as a dress that writes nothing, with --json and the per-repo values', () => {
    const c = commandFor('dress', { harness, set: { test_command: 'npm test', max: '2' }, json: true });
    expect(words(c.text.slice(CLI.length + 1))).toEqual(c.argv);
    const cmd = parseCommand(argvOf(c.text));
    expect(cmd).toMatchObject({ cmd: 'dress', harness: '../ship-0.1.0', target: '.', apply: false, json: true, set: { test_command: 'npm test', max: '2' } });
  });

  it('"write the files" carries --apply, and the CLI reads it as a write', () => {
    const c = commandFor('dress', { harness, set: { test_command: "it's npm test" }, apply: true });
    expect(c.argv).toContain('--apply');
    expect(parseCommand(argvOf(c.text))).toMatchObject({ cmd: 'dress', apply: true, set: { test_command: "it's npm test" } });
  });

  it('undress with --apply writes; doctor and validate parse', () => {
    expect(parseCommand(argvOf(commandFor('undress', { apply: true }).text))).toMatchObject({ cmd: 'undress', target: '.', apply: true });
    expect(parseCommand(argvOf(commandFor('undress').text))).toMatchObject({ cmd: 'undress', apply: false });
    expect(parseCommand(argvOf(commandFor('doctor').text))).toMatchObject({ cmd: 'doctor', target: '.' });
    expect(parseCommand(argvOf(commandFor('validate', { file: 'my flow.json' }).text))).toMatchObject({ cmd: 'validate', file: 'my flow.json' });
  });

  it('unzips beside the repo, into the folder the dress names', () => {
    expect(unzipCommand(zipName('ship', '0.1.0'), zipBase('ship', '0.1.0'))).toBe('unzip -q ~/Downloads/ship-0.1.0.zip -d ../ship-0.1.0');
    expect(PREFLIGHT).toBe('bash .flowbench/bin/fb.sh preflight');
  });

  it('quotes only when needed', () => {
    expect(shellQuote('../ship-0.1.0')).toBe('../ship-0.1.0');
    expect(shellQuote('a b')).toBe("'a b'");
    expect(words(shellQuote("it's"))).toEqual(["it's"]);
  });

  it('a draft zip says draft and carries its hash', () => {
    expect(zipName('ship', '0.1.0')).toBe('ship-0.1.0.zip');
    expect(zipName('ship', '0.1.0', 'abcdef0123456789')).toBe('ship-0.1.0-draft-abcdef01.zip');
  });

  it('the copied steps commit the harness before doctor checks it (preflight fails on uncommitted files)', () => {
    const seq = applySequence({ zipFile: zipName('ship', '0.1.0'), zipBase: zipBase('ship', '0.1.0'), branch: 'flowbench/ship-0.1.0-e221542b', harness: { name: 'ship', version: '0.1.0', hash: 'e221542bdeadbeef' }, set: { test_command: 'npm test' } });
    expect(seq.map((l) => l.key)).toEqual(['unzip', 'branch', 'apply', 'commit', 'doctor']);
    const [unzip, branch, apply, commit, doctor] = seq.map((l) => l.text);
    expect(unzip).toBe('unzip -q ~/Downloads/ship-0.1.0.zip -d ../ship-0.1.0');
    expect(branch).toBe('git switch -c flowbench/ship-0.1.0-e221542b');
    expect(parseCommand(argvOf(apply!))).toMatchObject({ cmd: 'dress', harness: '../ship-0.1.0', target: '.', apply: true, set: { test_command: 'npm test' } });
    expect(commit).toBe(`git add -A && git commit -m 'Dress with ship 0.1.0 (#e221542b)'`);
    expect(parseCommand(argvOf(doctor!))).toMatchObject({ cmd: 'doctor', target: '.' });
    // a plan pasted from the dry run: the harness is already unzipped
    expect(applySequence({ zipFile: 'x.zip', zipBase: 'x', branch: 'b', harness: { name: 'x', version: '1', hash: 'h' }, unzipped: true }).map((l) => l.key)).toEqual(['branch', 'apply', 'commit', 'doctor']);
  });
});
