/**
 * compile(file, {kit, compilerVersion}) → CompileResult (04-architecture §4-5). Pure and
 * deterministic: the same input and kit always give the same FileTree bytes and hash.
 */
import { parseWorkflow, type CompileOptions, type CompileResult, type FileEntry } from '@flowbench/schema';
import { LineWriter, sourceHash } from '../text/index.js';
import { hasErrors, validateWorkflow } from '../validate/index.js';
import { emitAgent, emitRunner } from './agents.js';
import { byPath, entryOf, treeHash } from './files.js';
import { emitJob } from './jobs.js';
import { emitArtifact, emitRule, emitScript } from './library.js';
import {
  buildManifest,
  emitClaudeMd,
  emitConfig,
  emitGitignore,
  emitHarnessJson,
  emitLock,
  emitManifest,
  emitOrigins,
  emitReadme,
  emitSettings,
  emitVersions,
  permissionsOf,
} from './meta.js';
import { Model, O } from './model.js';
import { emitEntry, emitOrchestrator, emitSkill, rootTriggers } from './skills.js';

export { Model } from './model.js';
export { writeJson, tag, Tagged, treeHash } from './files.js';

export function compile(input: unknown, opts: CompileOptions): CompileResult {
  const parsed = parseWorkflow(input);
  if (!parsed.ok) return { ok: false, diagnostics: parsed.diagnostics };
  const file = parsed.value;
  const diagnostics = validateWorkflow(file);
  if (hasErrors(diagnostics)) return { ok: false, diagnostics };

  const m = new Model(file);
  const src = sourceHash(file);
  const kitVersion = opts.kit.version;
  const perms = permissionsOf(m);
  const files: FileEntry[] = [];

  for (const a of m.usedAgents) files.push(...emitAgent(m, a));
  if (m.runner) files.push(emitRunner(m));
  for (const { info, s } of m.agentSteps()) files.push(emitJob(m, info, s));
  for (const t of rootTriggers(m)) files.push(emitEntry(m, t));
  for (const info of m.wfs) files.push(emitOrchestrator(m, info));
  for (const k of m.usedSkills) files.push(...emitSkill(m, k));
  for (const r of m.usedRules) files.push(emitRule(m, r));
  for (const a of m.usedArtifacts) if (a.template !== undefined) files.push(emitArtifact(m, a));
  for (const s of m.usedScripts) files.push(emitScript(m, s));
  files.push(emitSettings(m, perms), ...emitClaudeMd(m), emitGitignore());
  const config = emitConfig(m);
  if (config) files.push(config);
  const { manifest, tagged } = buildManifest(m, { sourceHash: src, compilerVersion: opts.compilerVersion, kitVersion }, perms);
  files.push(...emitManifest(tagged), emitReadme(m, perms), ...emitVersions(m), emitHarnessJson(file));

  // kit files, copied as they are
  for (const path of Object.keys(opts.kit.files).sort()) {
    if (files.some((f) => f.path === path)) continue;
    const k = opts.kit.files[path]!;
    files.push(entryOf(path, new LineWriter().add(k.content, O.kit(path)), k.executable));
  }

  // lock + origins: the lock's tree hash covers every file but the lock itself
  const versions = { sourceHash: src, compilerVersion: opts.compilerVersion, kitVersion };
  const draftLock = emitLock(m, { ...versions, treeHash: '' });
  files.push(emitOrigins([...files, draftLock].sort(byPath)));
  files.sort(byPath);
  files.push(emitLock(m, { ...versions, treeHash: treeHash(files) }));
  files.sort(byPath);

  return { ok: true, diagnostics, tree: { files, hash: treeHash(files), sourceHash: src }, manifest };
}
