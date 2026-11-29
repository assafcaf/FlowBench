import { claude } from './claude.js';
import { codex } from './codex.js';
import { pi } from './pi.js';
import type { TargetAdapter, TargetId } from './types.js';

export type { TargetAdapter, TargetCtx, TargetId } from './types.js';

export const ADAPTERS: Record<TargetId, TargetAdapter> = { claude, codex, pi } as Record<TargetId, TargetAdapter>;
