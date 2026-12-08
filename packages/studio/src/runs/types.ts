/**
 * The shapes the runs routes answer with live in @flowbench/schema (runs.ts), shared with the app
 * and the MCP tools. Runs themselves are the engine's (docs/cutover-spec.md): this server only
 * prepares a repository and starts a run through the Gateway.
 */
export type { LaunchAct, LaunchStage, StageState, LaunchStep, LaunchPlan, FolderGit, FolderInfo, FolderRow, FolderStateAnswer, RunEvent } from '@flowbench/schema';
