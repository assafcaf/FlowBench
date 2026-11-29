/** @flowbench/studio: the local server behind the editor's Claude panel. */
export { claudeMiddleware, validRequest, BASE, STUDIO_VERSION, MAX_TEXT_ATTACHMENT, MAX_IMAGE_ATTACHMENT, type HandlerOptions } from './http.js';
export { readGuard, readDirsFrom, realPath, inside, READ_TOOLS, type ReadGuard, type Decision } from './paths.js';
export { runTurn, memoryStore, studioTools, sessionOptions, systemPrompt, contextLine, userContent, OPEN_FILE, type Attachment, type StudioEvent, type TurnRequest, type TurnOptions } from './session.js';
export { chatStore as savedChats, validChat, validKey, MAX_CHATS, ChatError, type SavedChat, type ChatMeta, type ChatStore } from './chats.js';
