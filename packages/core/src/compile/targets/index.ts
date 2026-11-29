import { claude } from './claude.js';
import { codex } from './codex.js';
import type { TargetAdapter, TargetId } from './types.js';

export type { TargetAdapter, TargetCtx, TargetId } from './types.js';

export const ADAPTERS: Record<TargetId, TargetAdapter> = { claude, codex } as Record<TargetId, TargetAdapter>;
