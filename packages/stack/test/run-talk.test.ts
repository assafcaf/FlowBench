/** The run talk's configuration (src/run-talk.ts): accepted by the Assistant, and the same in the containers. */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assistantConfig } from '@flowbench/assistant';
import { RUN_TALK_PROFILE } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PROFILES } from '../src/app.js';
import { RUN_SERVER, runTalkProfile, runTalkServers } from '../src/run-talk.js';

const config = (servers: string, profiles: string) => assistantConfig({
  FLOWBENCH_ASSISTANT_DATA_DIR: '/data/assistant',
  FLOWBENCH_ASSISTANT_TOKEN_FILE: '/data/keys/assistant.token',
  FLOWBENCH_ASSISTANT_AGENT: JSON.stringify({ command: 'agent' }),
  FLOWBENCH_ASSISTANT_SERVERS: servers,
  FLOWBENCH_ASSISTANT_PROFILES: profiles,
});

describe('the run talk on one machine', () => {
  it('binds the run tools on the conversation\'s run with the turn\'s grant, allowed in the run-ask profile', () => {
    const servers = runTalkServers({ root: '/repo', gatewayUrl: 'http://127.0.0.1:7430' });
    const r = config(JSON.stringify(servers), JSON.stringify({ [RUN_TALK_PROFILE]: runTalkProfile('/repo') }));
    if (!r.ok) throw new Error(r.error.message);
    const tools = r.value.servers[RUN_SERVER];
    expect(tools).toMatchObject({ type: 'stdio', command: process.execPath, env: { FLOWBENCH_TOOLS_GATEWAY_URL: 'http://127.0.0.1:7430' } });
    const args = tools?.type === 'stdio' ? tools.args : [];
    expect(args.slice(-4)).toEqual(['--run', '{param:ref}', '--grant-file', '{param:grantFile}']);
    expect(args.some((a) => a.replaceAll('\\', '/').endsWith('packages/run-tools/src/main.ts'))).toBe(true);
    expect(r.value.profiles[RUN_TALK_PROFILE]).toMatchObject({ needsRef: true, servers: [RUN_SERVER], allow: [RUN_SERVER] });
    const built = runTalkServers({ root: '/app', gatewayUrl: 'http://gateway:7430', built: true })[RUN_SERVER] as { args: string[] };
    expect(built.args[0]?.replaceAll('\\', '/')).toBe('/app/packages/stack/dist/runtools.mjs');
  });

  it('is the default run-ask profile, and its instructions say to set at once and never reach the run\'s agents', () => {
    expect(DEFAULT_PROFILES[RUN_TALK_PROFILE]).toMatchObject({ servers: [RUN_SERVER], allow: [RUN_SERVER] });
    const text = readFileSync(DEFAULT_PROFILES[RUN_TALK_PROFILE].instructions, 'utf8');
    expect(text).toContain('set it at once. Do not ask them to confirm');
    expect(text).toContain('Never send anything to the run\'s agents');
    expect(text).toContain('publish a new\n  version and Continue');
  });
});

describe('the run talk in the containers (compose.yaml)', () => {
  const read = (f: string): string => readFileSync(fileURLToPath(new URL(`../../../${f}`, import.meta.url)), 'utf8');
  const fallback = (text: string, name: string): string => {
    const line = text.split('\n').find((l) => l.trim().startsWith(`${name}: \${${name}:-`)) ?? '';
    return line.trim().slice(`${name}: \${${name}:-`.length, -1);
  };

  it('binds the built run tools the same way, and the Assistant accepts it', () => {
    const compose = read('compose.yaml');
    const r = config(fallback(compose, 'FLOWBENCH_ASSISTANT_SERVERS'), fallback(compose, 'FLOWBENCH_ASSISTANT_PROFILES'));
    if (!r.ok) throw new Error(r.error.message);
    const ours = runTalkProfile('/app');
    expect(r.value.profiles[RUN_TALK_PROFILE]).toMatchObject({ ...ours, instructions: ours.instructions.replaceAll('\\', '/') });
    const tools = r.value.servers[RUN_SERVER];
    const local = runTalkServers({ root: '/app', gatewayUrl: 'http://gateway:7430', built: true })[RUN_SERVER] as { args: string[]; env: Record<string, string> };
    expect(tools?.type === 'stdio' ? { args: tools.args, env: tools.env } : undefined).toEqual({ args: local.args.map((x) => x.replaceAll('\\', '/')), env: local.env });
    expect(existsSync(fileURLToPath(new URL('../profiles/run-ask.md', import.meta.url)))).toBe(true);
  });

  it('runs the run tools from source in dev mode (compose.dev.yaml)', () => {
    const dev = config(fallback(read('compose.dev.yaml'), 'FLOWBENCH_ASSISTANT_SERVERS'), JSON.stringify({ [RUN_TALK_PROFILE]: runTalkProfile('/app') }));
    if (!dev.ok) throw new Error(dev.error.message);
    const tools = dev.value.servers[RUN_SERVER];
    expect(tools?.type === 'stdio' ? tools.args.slice(0, 2) : []).toEqual(['/app/node_modules/tsx/dist/cli.mjs', '/app/packages/run-tools/src/main.ts']);
  });
});
