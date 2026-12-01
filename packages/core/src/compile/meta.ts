/** Small repo-level files: gitignore and gitattributes lines and config.env. Permissions are in
 *  perms.ts, the manifest, lock and origins in manifest.ts, README and CLAUDE.md in readme.ts. */
import type { FileEntry } from '@flowbench/schema';
import { LineWriter } from '../text/index.js';
import { oneLine } from '../text/prose.js';
import { FB } from './fbsh.js';
import { entryOf } from './files.js';
import { O, type Model } from './model.js';

export function emitGitignore(): FileEntry {
  const w = new LineWriter();
  for (const l of ['.work/', '.claude/worktrees/', '*.flowbench-new']) w.add(l, O.compiler('gitignore'));
  return entryOf('payload/gitignore.lines', w);
}

/** `.gitattributes` lines forcing LF on every folder of managed files (the ones the dress lock
 *  hashes): with core.autocrlf=true a fresh clone or worktree would check them out with CRLF, so
 *  their sha256 (`fb.sh check|script|dispatch`) would differ and bash would choke on the scripts.
 *  `.flowbench/` as a whole; elsewhere the folder two levels deep (`.claude/agents/`), never a
 *  merged file of yours (settings.json, CLAUDE.md, AGENTS.md). Only lines a repo lacks are appended. */
export function emitGitattributes(files: FileEntry[]): FileEntry {
  const paths = new Set<string>();
  for (const f of files) {
    if (f.policy !== 'managed' || !f.target) continue;
    const parts = f.target.split('/');
    // a managed file right under a folder of yours (none today) is named alone
    paths.add(parts[0] === '.flowbench' ? '.flowbench/**' : parts.length < 3 ? f.target : parts.slice(0, 2).join('/') + '/**');
  }
  const w = new LineWriter();
  for (const p of [...paths].sort()) w.add(`${p} text eol=lf`, O.compiler('gitattributes'));
  return entryOf('payload/gitattributes.lines', w);
}

export function emitConfig(m: Model): FileEntry | undefined {
  if (!m.targetParams.size) return undefined;
  const w = new LineWriter();
  w.add(`# Per-repository values for the FlowBench harness "${m.file.harness.name}".`, O.harness('name'));
  w.add(`# This file is yours once written: dressing again never changes it. Read a value with: ${FB} config <name>`, O.compiler('config'));
  for (const p of m.targetParams.values()) {
    const need = m.needParams.has(p.name);
    const o = (field?: string) => (need ? O.compiler('needs') : O.ent('param', p.name, field));
    w.blank(o());
    w.add(`# ${oneLine(p.description)}`, o('description'));
    w.add(`${p.name}=${p.value ?? ''}`, o('value'));
  }
  return entryOf('payload/config.env', w);
}
