/** @flowbench/studio: the local server behind the editor's agent panel (ACP client + tools). */
export { claudeMiddleware, validRequest, BASE, STUDIO_VERSION, MAX_TEXT_ATTACHMENT, MAX_IMAGE_ATTACHMENT, type HandlerOptions } from './http.js';
export { readGuard, readDirsFrom, realPath, inside, READ_TOOLS, type ReadGuard, type Decision } from './paths.js';
export { runTurn, canEdit, memoryStore, systemPrompt, contextLine, userContent, OPEN_FILE, type Attachment, type TurnRequest, type TurnOptions } from './session.js';
export type { StudioEvent, PermissionOptionView } from './events.js';
export { runAcpTurn, probeAgent, modelOption, mcpServerFor, sameKey, hashOf, friendlyError, detailOf, toolTitle, BRIDGE, type AcpTurn, type SessionKey, type PermissionEvent } from './acp.js';
export { AGENTS, agentOf, agentStatus, onPath, type AgentId, type AgentSpec, type AgentStatus, type AgentLaunch } from './agents.js';
export { configStore, DEFAULT_CONFIG, MAX_RECENT, type PanelConfig, type ConfigStore } from './config.js';
export { bindTools, buildServer, serveMcp, MCP_NAME, READ_ONLY } from './tools-mcp.js';
export { chatStore as savedChats, validChat, validKey, MAX_CHATS, ChatError, type SavedChat, type ChatMeta, type ChatStore } from './chats.js';
export type { LaunchStage, StageState, LaunchStep, LaunchPlan, RunEvent } from './runs/types.js';
export { createRunManager, RunError, NEEDS_CLAUDE, lockHarness, type RunManager, type RunManagerOptions, type FolderInfo, type RecentStore, type RepoStore } from './runs/manager.js';
export { createRepos, osPickFolder, REPO_NAME, type PickFolder, type Repos } from './runs/repos.js';
export { createLauncher, emptySettings, launchBody, commitMessage, ownedBy, STAGES, PLAN_TTL_MS, type Launcher, type LaunchBody, type EngineStart, type EngineReader } from './runs/launch.js';
export { git, gitInfo, commitPaths, type GitInfo } from './runs/git.js';
export { shellFb, stopTree, FB_TIMEOUT_MS, type Fb, type FbOptions, type FbResult } from './runs/fb.js';
export { ENGINE, ENGINE_PATH, ENTRY, installEngine, mainCheckout, delegates } from './runs/engine.js';
export { runsRoute, crossSite } from './runs/routes.js';
export { catalogStore, findRoute, agentAsk, validProjects, FIND_INSTRUCTIONS, type Catalog, type CatalogProject, type CatalogStore, type Ask } from './find.js';
