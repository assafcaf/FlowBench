import type { DressPlan, FileEntry, FilePolicy, FileTree, TargetSnapshot } from '@flowbench/schema';
import { BAK_SUFFIX, baseCopies, lockChanged, sha256Hex } from '../../src/index.js';
import { must } from '../../src/fault.js';

export function entry(path: string, content: string, policy: FilePolicy, target?: string, executable = false): FileEntry {
  return {
    path,
    ...(target ? { target } : {}),
    content,
    executable,
    policy,
    lines: [],
    sources: [],
    sha256: sha256Hex(content),
  };
}

/** A hand-built harness tree. `managed` maps target paths under .claude/ to content. */
export function tree(opts: {
  name?: string;
  version?: string;
  managed?: Record<string, string>;
  settings?: unknown;
  claudeMd?: string;
  gitignore?: string;
  gitattributes?: string;
  configEnv?: string;
  exec?: string[];
  /** More payload files: [payload path, target path, policy, content]. */
  extra?: Array<[string, string, FilePolicy, string]>;
  targets?: string[];
}): FileTree {
  const name = opts.name ?? 'pad';
  const version = opts.version ?? '1.0.0';
  const files: FileEntry[] = [
    entry('harness.lock.json', JSON.stringify({ name, version, compilerVersion: '0.1.0', kitVersion: '0.1.0', ...(opts.targets ? { targets: opts.targets } : {}) }) + '\n', 'harness-only'),
    entry('README.md', `# ${name}\n`, 'harness-only'),
  ];
  for (const [t, c] of Object.entries(opts.managed ?? {}))
    files.push(entry('payload/claude/' + t.replace(/^\.claude\//, ''), c, 'managed', t, (opts.exec ?? []).includes(t)));
  if (opts.settings !== undefined) files.push(entry('payload/settings.json', JSON.stringify(opts.settings, null, 2) + '\n', 'json-merge', '.claude/settings.json'));
  if (opts.claudeMd !== undefined) files.push(entry('payload/claude-md-block.md', opts.claudeMd, 'md-block', 'CLAUDE.md'));
  if (opts.gitignore !== undefined) files.push(entry('payload/gitignore.lines', opts.gitignore, 'lines', '.gitignore'));
  if (opts.gitattributes !== undefined) files.push(entry('payload/gitattributes.lines', opts.gitattributes, 'lines', '.gitattributes'));
  if (opts.configEnv !== undefined) files.push(entry('payload/config.env', opts.configEnv, 'once', '.flowbench/config.env'));
  for (const [p, t, pol, c] of opts.extra ?? []) files.push(entry(p, c, pol, t));
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  const hash = sha256Hex(files.map((f) => `${f.path}\0${f.executable ? 755 : 644}\0${f.sha256}\n`).join(''));
  return { files, hash, sourceHash: sha256Hex(name + version) };
}

export function repo(files: Record<string, string> = {}, git: Partial<TargetSnapshot['git']> = {}): TargetSnapshot {
  return { files: { ...files }, base: {}, git: { isRepo: true, dirtyPaths: [], ...git } };
}

/** What the CLI applier does, in memory: steps, .bak, base copies, then the lock. */
export function apply(target: TargetSnapshot, plan: DressPlan, harness?: FileTree, undress = false): TargetSnapshot {
  if (plan.blockers.length) throw new Error('blocked: ' + plan.blockers.join(' | '));
  const files = { ...target.files };
  for (const s of plan.steps) {
    if (s.action === 'backup') {
      files[s.path + BAK_SUFFIX] = must(files[s.path], 'files[s.path]');
      if (s.content === undefined) Reflect.deleteProperty(files, s.path);
      else files[s.path] = s.content;
    } else if (s.action === 'delete') Reflect.deleteProperty(files, s.path);
    else if (s.content !== undefined && ['create', 'update', 'merge'].includes(s.action)) files[s.path] = s.content;
  }
  const b = baseCopies(undress ? undefined : harness, target, plan);
  const base = { ...target.base, ...b.write };
  for (const p of b.remove) Reflect.deleteProperty(base, p);
  const next: TargetSnapshot = { files, base, git: target.git };
  if (!undress) {
    const lock = lockChanged(plan, target) ? plan.lock : target.lock;
    if (lock) next.lock = lock;
  }
  return next;
}

export const actions = (plan: DressPlan): Record<string, string> => Object.fromEntries(plan.steps.map((s) => [s.path, s.action]));
