/** @flowbench/studio: the local server beside the editor that prepares repositories for the Run dialog (until a Repos service exists). The Assistant, its settings and Find's rerank are the Assistant service's. */
export { claudeMiddleware, reposRoot, BASE, STUDIO_VERSION, ADD_REPO_HOW, type HandlerOptions, type LaunchGrants } from './http.js';
export { createRootRepos, cloneSource, gitClone, CLONE_MS, CLONES_AT_ONCE, URL_CHARS, type Cloner, type RootRepos } from './runs/root-repos.js';
export { readGuard, readDirsFrom, realPath, inside, READ_TOOLS, type ReadGuard, type Decision } from './paths.js';
export { AGENTS, agentOf, onPath, type AgentId, type AgentSpec, type AgentLaunch } from './agents.js';
export { configStore, DEFAULT_CONFIG, MAX_RECENT, type PanelConfig, type ConfigStore } from './config.js';
export type { LaunchStage, StageState, LaunchStep, LaunchPlan, RunEvent } from './runs/types.js';
export { createRunManager, RunError, NEEDS_CLAUDE, lockHarness, type RunManager, type RunManagerOptions, type FolderInfo, type RecentStore, type RepoStore } from './runs/manager.js';
export { createRepos, osPickFolder, type PickFolder, type Repos } from './runs/repos.js';
export { createLauncher, emptySettings, launchBody, STAGES, PLAN_TTL_MS, type Launcher, type LaunchBody, type EngineStart, type EnginePreflight, type EngineInstall, type EngineReader } from './runs/launch.js';
export { git, gitInfo, commitPaths, type GitInfo } from './runs/git.js';
export { shellFb, stopTree, FB_TIMEOUT_MS, type Fb, type FbOptions, type FbResult } from './runs/fb.js';
export { ENGINE, ENGINE_PATH, ENTRY, installEngine, mainCheckout, delegates } from './runs/engine.js';
export { runsRoute, crossSite } from './runs/routes.js';
