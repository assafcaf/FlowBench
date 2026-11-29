import { claude } from './claude.js';
import type { TargetAdapter, TargetId } from './types.js';

export type { TargetAdapter, TargetCtx, TargetId } from './types.js';

export const ADAPTERS: Record<TargetId, TargetAdapter> = { claude } as Record<TargetId, TargetAdapter>;
