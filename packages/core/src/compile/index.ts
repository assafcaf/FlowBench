/**
 * compile(file, {kit, compilerVersion}) → CompileResult (04-architecture §4-5). Pure and
 * deterministic: the same input and kit always give the same FileTree bytes and hash.
 */
import { parseWorkflow, type CompileOptions, type CompileResult, type FileEntry, type WorkflowFile } from '@flowbench/schema';
import { LineWriter, sourceHash } from '../text/index.js';
import { hasErrors, validateWorkflow } from '../validate/index.js';
import { byPath, entryOf, treeHash } from './files.js';
import { emitAgentFiles } from './agents.js';
import { emitArtifact, emitRule, emitScript } from './library.js';
import { buildManifest, emitDressedWorkflow, emitHarnessJson, emitLock, emitManifest, emitOrigins, emitVersions } from './manifest.js';
import { emitConfig, emitGitattributes, emitGitignore } from './meta.js';
import { permissionsOf } from './perms.js';
import { emitReadme } from './readme.js';
import { Model, O } from './model.js';
import { runPlanOf, type RunPlan } from './plan.js';
import { resolveTargets } from './targets/config.js';
import { ADAPTERS } from './targets/index.js';
import { AGENTS_SKILLS, emitExecShared } from './targets/shared.js';
import { emitWayOfWorking, WAY_OF_WORKING } from './way.js';
import { explicitOnly } from './targets/codex.js';
import { must } from '../fault.js';

export { Model } from './model.js';
export { writeJson, tag, Tagged, treeHash } from './files.js';
export { piTools, piToolList } from './targets/pi.js';
export { looseStep, turnLimitOf, WAY_OF_WORKING } from './way.js';
export { resolveTargets, targetConfigs, agentHarnesses, harnessOfAgent, runHarnesses, parseTargetList, isTargetId, type ResolvedTarget } from './targets/config.js';

export function compile(input: unknown, opts: CompileOptions): CompileResult {
  const parsed = parseWorkflow(input);
  if (!parsed.ok) return { ok: false, diagnostics: parsed.diagnostics };
  // ADR-0063: `session: fresh` is the default said aloud: it compiles to the same bytes, and pin, as saying nothing
  const file = withoutDefaultSessions(parsed.value);
  const servers = opts.servers ?? 'harness';
  // ADR-0068: only the installable harness carries the suggested way of working
  const way = opts.wayOfWorking === 'skill' && servers === 'harness';
  const diagnostics = validateWorkflow(file, { ...(opts.targets === undefined ? {} : { targets: opts.targets }), ...(way ? { wayOfWorking: true } : {}) });
  if (hasErrors(diagnostics)) return { ok: false, diagnostics };

  const targets = resolveTargets(file, opts.targets);
  // every run is walked by the platform's engine: the harness carries the workflow, never a protocol
  const m = new Model(file);
  const src = sourceHash(file);
  const kitVersion = opts.kit.version;
  const perms = permissionsOf(m);
  const files: FileEntry[] = [];

  // shared parts, once
  for (const r of m.usedRules) files.push(emitRule(m, r));
  for (const a of m.usedArtifacts) if (a.template !== undefined) files.push(emitArtifact(m, a));
  for (const s of m.usedScripts) files.push(emitScript(m, s));
  for (const a of m.usedAgents) files.push(...emitAgentFiles(a));
  files.push(emitGitignore());
  // the layer the exec targets share (roles, .agents/skills, AGENTS.md), once
  if (targets.some((t) => t.orchestration === 'exec')) files.push(...emitExecShared(m));
  // each target's own layer
  for (const t of targets) {
    files.push(...ADAPTERS[t.id].emit(m, { perms, target: t, servers }));
  }
  const config = emitConfig(m);
  if (config) files.push(config);
  const { manifest, tagged } = buildManifest(m, { sourceHash: src, compilerVersion: opts.compilerVersion, kitVersion }, perms);
  if (way) {
    const roots = [...(targets.some((t) => t.id === 'claude') ? ['payload/claude/skills'] : []), ...(targets.some((t) => t.orchestration === 'exec') ? [AGENTS_SKILLS] : [])];
    files.push(...emitWayOfWorking(m, manifest, roots));
    // Codex reads no disable-model-invocation: only a person loads it there too
    if (targets.some((t) => t.id === 'codex')) files.push(explicitOnly(m.ns + WAY_OF_WORKING, O.compiler(WAY_OF_WORKING)));
  }
  const ids = targets.map((t) => t.id);
  files.push(...emitManifest(tagged), emitReadme(m, perms, targets.map((t) => ({ id: t.id, readme: ADAPTERS[t.id].readme })), servers, way), ...emitVersions(m), emitHarnessJson(file), emitDressedWorkflow(file));

  // kit files, copied as they are
  for (const path of Object.keys(opts.kit.files).sort()) {
    if (files.some((f) => f.path === path)) continue;
    const k = must(opts.kit.files[path], 'opts.kit.files[path]');
    files.push(entryOf(path, new LineWriter().add(k.content, O.kit(path)), k.executable));
  }
  files.push(emitGitattributes(files));

  // lock + origins: the lock's tree hash covers every file but the lock itself
  const versions = { sourceHash: src, compilerVersion: opts.compilerVersion, kitVersion, targets: ids };
  const draftLock = emitLock(m, { ...versions, treeHash: '' });
  files.push(emitOrigins([...files, draftLock].sort(byPath)));
  files.sort(byPath);
  files.push(emitLock(m, { ...versions, treeHash: treeHash(files) }));
  files.sort(byPath);

  return { ok: true, diagnostics, tree: { files, hash: treeHash(files), sourceHash: src }, manifest };
}

export { DRESSED_WORKFLOW } from './manifest.js';
/** The compiler version written into each harness's manifest and lock (= @flowbench/core's package
 *  version; a test keeps them equal). One value for the CLI, the app and the run engine. */
export const COMPILER_VERSION = '0.1.0';
export { type PlanBrief } from './brief.js';
export { RUN_PLAN_FORMAT, PLAN_MERGE_TRIES, runPlanOf, type RunPlan, type PlanWf, type PlanStep, type PlanAgent, type PlanScript, type PlanGate, type PlanWorkflow, type PlanEnd, type PlanTrigger, type PlanRoute, type PlanLoop, type PlanItems, type RunPolicy } from './plan.js';

/** The file with every agent step's `session: fresh` left out: the default, so it changes nothing compiled (ADR-0063). */
export function withoutDefaultSessions(file: WorkflowFile): WorkflowFile {
  const said = file.workflows.some((w) => w.steps.some((s) => s.kind === 'agent' && s.session === 'fresh'));
  if (!said) return file;
  return {
    ...file,
    workflows: file.workflows.map((w) => ({
      ...w,
      steps: w.steps.map((s) => {
        if (s.kind !== 'agent' || s.session !== 'fresh') return s;
        const { session: _fresh, ...rest } = s;
        return rest;
      }),
    })),
  };
}

/** The run plan of a workflow file (plan.ts), or the diagnostics that stop it compiling. */
export function runPlan(input: unknown, opts: { targets?: CompileOptions['targets'] } = {}): { ok: true; plan: RunPlan } | { ok: false; diagnostics: CompileResult['diagnostics'] } {
  const parsed = parseWorkflow(input);
  if (!parsed.ok) return { ok: false, diagnostics: parsed.diagnostics };
  const diagnostics = validateWorkflow(parsed.value, opts.targets === undefined ? {} : { targets: opts.targets });
  if (hasErrors(diagnostics)) return { ok: false, diagnostics };
  return { ok: true, plan: runPlanOf(new Model(parsed.value), opts.targets) };
}
