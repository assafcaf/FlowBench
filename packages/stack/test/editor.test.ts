/** The editor Assistant's configuration (src/editor.ts): accepted by the Assistant as it is. */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assistantConfig } from '@flowbench/assistant';
import { afterEach, describe, expect, it } from 'vitest';
import { READ_TOOLS, TOOLS_SERVER, editorInstructions, editorProfile, editorServers } from '../src/editor.js';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the editor Assistant on one machine', () => {
  const setup = { root: '/repo', gatewayUrl: 'http://127.0.0.1:7430', readDirs: ['/repos/shop'] };

  it('binds the workflow tools on the conversation\'s project, allowed, with edits gated by the turn\'s mode', () => {
    const servers = editorServers(setup);
    expect(servers[TOOLS_SERVER]).toMatchObject({ type: 'stdio', command: process.execPath, env: { FLOWBENCH_TOOLS_GATEWAY_URL: 'http://127.0.0.1:7430' } });
    const r = assistantConfig({
      FLOWBENCH_ASSISTANT_DATA_DIR: '/data',
      FLOWBENCH_ASSISTANT_TOKEN_FILE: '/data/token',
      FLOWBENCH_ASSISTANT_AGENT: JSON.stringify({ command: 'agent' }),
      FLOWBENCH_ASSISTANT_SERVERS: JSON.stringify(servers),
      FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: editorProfile(setup, '/data/editor.md') }),
    });
    if (!r.ok) throw new Error(r.error.message);
    const tools = r.value.servers[TOOLS_SERVER];
    expect(tools?.type === 'stdio' ? tools.args : []).toEqual(expect.arrayContaining(['{param:ref}', '{param:grantFile}', '{param:modeFile}']));
    expect(r.value.profiles['editor']).toMatchObject({ needsRef: true, instructions: '/data/editor.md', servers: [TOOLS_SERVER], allow: [TOOLS_SERVER], gate: { server: TOOLS_SERVER, reads: [...READ_TOOLS] }, reads: { folders: ['/repos/shop'], ask: true } });
  });

  it('writes instructions from the authoring skill, naming the folders it reads', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fb-editor-'));
    made.push(root);
    mkdirSync(join(root, 'skills', 'flowbench-author'), { recursive: true });
    writeFileSync(join(root, 'skills', 'flowbench-author', 'SKILL.md'), '---\nname: x\n---\n\nThe skill.');
    const text = await editorInstructions(root, ['/repos/shop']);
    expect(text).toContain('Files in /repos/shop, and files the person names');
    expect(text).toContain('The skill.');
    expect(text).not.toContain('name: x');
    // no skill there: the instructions alone, and no folder named
    const bare = await editorInstructions(join(root, 'none'), []);
    expect(bare).toContain('Files the person names');
    expect(bare.endsWith('# How to author a FlowBench workflow\n\n')).toBe(true);
  });
});

describe('the editor Assistant in the containers (compose.yaml)', () => {
  /** A variable's default in compose.yaml: `NAME: ${NAME:-<default>}`. */
  const compose = readFileSync(fileURLToPath(new URL('../../../compose.yaml', import.meta.url)), 'utf8');
  const fallback = (name: string): string => {
    const line = compose.split('\n').find((l) => l.trim().startsWith(`${name}: \${${name}:-`)) ?? '';
    return line.trim().slice(`${name}: \${${name}:-`.length, -1);
  };

  it('binds the same tools, allowed and gated the same way, and the Assistant accepts it', () => {
    const r = assistantConfig({
      FLOWBENCH_ASSISTANT_DATA_DIR: '/data/assistant',
      FLOWBENCH_ASSISTANT_TOKEN_FILE: '/data/keys/assistant.token',
      FLOWBENCH_ASSISTANT_AGENT: fallback('FLOWBENCH_ASSISTANT_AGENT'),
      FLOWBENCH_ASSISTANT_SERVERS: fallback('FLOWBENCH_ASSISTANT_SERVERS'),
      FLOWBENCH_ASSISTANT_PROFILES: fallback('FLOWBENCH_ASSISTANT_PROFILES'),
    });
    if (!r.ok) throw new Error(r.error.message);
    const ours = editorProfile({ root: '/app', gatewayUrl: 'http://gateway:7430', readDirs: ['/repos'] }, '/data/assistant/editor.md');
    expect(r.value.profiles['editor']).toMatchObject(ours);
    const tools = r.value.servers[TOOLS_SERVER];
    const local = editorServers({ root: '/app', gatewayUrl: 'http://gateway:7430', readDirs: [], built: true })[TOOLS_SERVER] as { args: string[]; env: Record<string, string> };
    expect(tools?.type === 'stdio' ? { args: tools.args, env: tools.env } : undefined).toEqual({ args: local.args.map((x) => x.replaceAll('\\', '/')), env: local.env }); // the containers are Linux; on Windows join() gives backslashes
  });
});
