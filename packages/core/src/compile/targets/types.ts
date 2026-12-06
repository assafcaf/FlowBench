/**
 * Target adapters (docs/research/harness-targets.md §3.1): the shared parts of a harness are
 * emitted once by compile(); each selected target adds only its own thin layer (agent files,
 * entry command, permissions, hooks, instructions block, launcher).
 */
import type { Diagnostic, FileEntry, TargetId } from '@flowbench/schema';
import type { Perms } from '../perms.js';
import type { Model } from '../model.js';
import type { ResolvedTarget } from './config.js';

export type { TargetId };

export interface TargetCtx {
  perms: Perms;
  /** This target as configured (model alias map, effort map). */
  target: ResolvedTarget;
  /** Who gives agents their plugins' servers (CompileOptions.servers): `engine` leaves `.mcp.json` out. */
  servers: 'harness' | 'engine';
}

export interface TargetAdapter {
  id: TargetId;
  /** How the target was once orchestrated, kept as configured: every run is now walked by the
   *  platform's engine (docs/engine.md), so the harness carries no orchestration for either. */
  orchestration: 'native' | 'exec';
  /** This target's files (payload paths). */
  emit(m: Model, ctx: TargetCtx): FileEntry[];
  /** Diagnostics for what this target cannot carry (T rules). */
  check(m: Model): Diagnostic[];
  /** This target's line under the README's "Targets" (shown when the targets are not Claude alone). */
  readme: string;
  /** Names the CLI already uses (F4 per target). */
  builtins: { agents: string[]; commands: string[] };
}
