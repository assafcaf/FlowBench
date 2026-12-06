/**
 * The editor Assistant's configuration on one machine (docs/cutover-spec.md, ADR-0029): the
 * workflow tools as the tool server `flowbench` on the project's shared draft, the folders a turn may
 * read, and the instructions every editor turn gets. Configuration, never code in the Assistant: the
 * Assistant knows only a profile that binds a server, allows it, gates its edits by the turn's mode,
 * and names its reads.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The tool server's name, as tool calls name it (`mcp__flowbench__describe`). */
export const TOOLS_SERVER = 'flowbench';

/** The workflow tools that only read: they run in any mode (packages/mcp/src/tools.ts, readOnly). */
export const READ_TOOLS = ['compile_preview', 'describe', 'explain_rule', 'get_example', 'get_schema', 'list_examples', 'list_library', 'validate'] as const;

/** The draft's name to the tools (packages/workflow-tools DRAFT_FILE). */
const DRAFT_FILE = 'workflow.json';

export interface EditorSetup {
  /** This repository's root: where the tools and the authoring skill are. */
  root: string;
  /** The Gateway the tools reach the draft through, as the person. */
  gatewayUrl: string;
  /** Absolute folders a turn may read without asking. */
  readDirs: readonly string[];
  /** The tools as built JavaScript (`packages/stack/dist/draft.mjs`, the images: docker/build.mjs), not their sources through tsx. */
  built?: boolean;
}

/** `FLOWBENCH_ASSISTANT_SERVERS`: the workflow tools, started per turn on the conversation's project. */
export function editorServers(s: EditorSetup): Record<string, unknown> {
  return {
    [TOOLS_SERVER]: {
      type: 'stdio',
      command: process.execPath,
      args: [...(s.built ? [join(s.root, 'packages', 'stack', 'dist', 'draft.mjs')] : [join(s.root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(s.root, 'packages', 'mcp', 'src', 'draft-main.ts')]), '--project', '{param:ref}', '--grant-file', '{param:grantFile}', '--mode-file', '{param:modeFile}'],
      env: { FLOWBENCH_TOOLS_GATEWAY_URL: s.gatewayUrl },
    },
  };
}

/** The `editor` profile: the tools allowed, their edits gated by the turn's mode, reads outside the folders asked. */
export function editorProfile(s: EditorSetup, instructions: string): Record<string, unknown> {
  return {
    description: 'The editor\'s Assistant, about a project',
    needsRef: true,
    instructions,
    servers: [TOOLS_SERVER],
    allow: [TOOLS_SERVER],
    gate: { server: TOOLS_SERVER, reads: [...READ_TOOLS] },
    reads: { folders: [...s.readDirs], ask: true },
  };
}

/** The instructions an editor turn gets: how to work beside the person, then the authoring skill. */
export async function editorInstructions(root: string, readDirs: readonly string[]): Promise<string> {
  const read = async (p: string): Promise<string> => {
    try {
      return await readFile(join(root, p), 'utf8');
    } catch {
      return '';
    }
  };
  const skill = (await read('skills/flowbench-author/SKILL.md')).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '');
  const ref = await read('skills/flowbench-author/reference.md');
  const open = readDirs.length > 0 ? `Files in ${readDirs.join(', ')}, and files` : 'Files';
  return [
    'You are an AI agent working inside the FlowBench workflow editor next to the person. They see the workflow drawn on a canvas.',
    `The workflow is the project's shared draft, the file "${DRAFT_FILE}" to the flowbench tools: pass file "${DRAFT_FILE}" to every flowbench tool; it is not on disk. Change it only through the flowbench tools.`,
    `You can read files on this computer with your read and search tools (always absolute paths). ${open} the person names in the message, open at once; for anything else the person is asked first, so just read it. If they deny it, say what you needed and carry on without it. Never write files.`,
    'A file:// link is a path: file:///D:/a%20b/c.html is D:\\a b\\c.html. Use that to build a workflow from a document the person points at.',
    'Files the person attaches come inside <attachment name="..."> tags in their message; other attached files (PDFs, large files) are saved on this machine and the message gives their path: read them.',
    'A turn may be read-only (ask mode). Then answer questions as they are; when the request needs a change, call the edit tools as usual: the person is asked to open edit mode, and your call goes on if they do. If they keep it read-only, the tool refuses: then say what you would change. Never tell them to switch modes yourself: they are asked. For a large or risky change (for example writing many new scripts that have not run anywhere) you may confirm the plan first, in your own words.',
    'Each edit is saved to the draft at once, where the person watches it on the canvas and everyone on the project sees it. So make the change instead of asking whether to. If a tool answers that the draft changed since you read it, run describe again before editing.',
    'Ask only when the process itself is unclear (who approves, how many retries). They may have edited the workflow since your last turn: run describe before you edit.',
    'Work until validate reports valid: true when you changed the structure. Reply in a few short sentences: what you changed, and any problem left. No JSON in replies.',
    'Compiling to disk and dressing a repository are buttons in the editor, not your job.',
    '',
    '# How to author a FlowBench workflow',
    '',
    [skill, ref].filter((x) => x !== '').join('\n\n---\n\n'),
  ].join('\n');
}
