/** What each exec target can carry, for its adapter and for the T rules (validate/targets.ts). */
import type { TargetId } from '@flowbench/schema';

/** Skills Codex CLI bundles (T7), seen in codex-cli 0.172.0. */
export const CODEX_BUILTIN_SKILLS = ['create-statusline', 'imagegen', 'openai-docs', 'review-agent', 'skill-creator', 'skill-installer'];

/** Claude Code tool → Pi tool (`--tools`). Tools not here are dropped on Pi (T3), except the
 *  ones exec mode replaces with fb.sh or a file read. */
export const PI_TOOLS: Record<string, string> = { Read: 'read', Edit: 'edit', Write: 'write', Bash: 'bash', Grep: 'grep', Glob: 'find', LS: 'ls' };
export const EXEC_REPLACED_TOOLS = ['Agent', 'Task', 'Skill', 'SendMessage', 'TodoWrite'];

/** Hook events the Pi guard extension maps (PreToolUse → tool_call, PostToolUse → tool_result). */
export const PI_HOOK_EVENTS = ['PreToolUse', 'PostToolUse'];

/** Pi's built-in slash commands (T7), from its docs/slash-commands.md (pi 1.7.0). */
export const PI_BUILTIN_COMMANDS = [
  'settings', 'model', 'thinking', 'scoped-models', 'login', 'logout', 'llama', 'new', 'resume', 'name', 'session', 'tree', 'fork',
  'clone', 'compact', 'import', 'copy', 'export', 'share', 'bug', 'trust', 'mcp', 'reload', 'hotkeys', 'changelog', 'quit', 'skill',
];

/**
 * Whether each harness's ACP agent can continue a session it ended (T11, ADR-0063): its
 * `initialize` answer offers `sessionCapabilities.resume` or `loadSession`. A declared default
 * (assumption K10), proven per pinned agent by the recorded answers in
 * `test/validate/acp-initialize.json`, until the machine's readiness says it (follow-up).
 * Anything not proven is false, so the compiler refuses `session: keep` there instead of guessing.
 */
export const SESSION_RESUME: Readonly<Record<TargetId, boolean>> = { claude: true, codex: true, pi: true };
