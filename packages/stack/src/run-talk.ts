/**
 * The run talk's configuration on one machine (ADR-0060): the run tools as the tool server `run`,
 * started per turn on the conversation's run with the grant the Gateway minted for that talk (GW21),
 * and the `run-ask` profile that binds and allows them. Configuration, never code in the Assistant.
 */
import { join } from 'node:path';

/** The tool server's name, as tool calls name it (`mcp__run__set_run_control`). */
export const RUN_SERVER = 'run';

export interface RunTalkSetup {
  /** This repository's root: where the tools and the profile's instructions are. */
  root: string;
  /** The Gateway the tools reach the run through, with the talk's grant. */
  gatewayUrl: string;
  /** The tools as built JavaScript (`packages/stack/dist/runtools.mjs`), not their sources through tsx. */
  built?: boolean;
}

/** `FLOWBENCH_ASSISTANT_SERVERS`' entry for the run tools, on the conversation's run. */
export function runTalkServers(s: RunTalkSetup): Record<string, unknown> {
  return {
    [RUN_SERVER]: {
      type: 'stdio',
      command: process.execPath,
      args: [...(s.built ? [join(s.root, 'packages', 'stack', 'dist', 'runtools.mjs')] : [join(s.root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(s.root, 'packages', 'run-tools', 'src', 'main.ts')]), '--run', '{param:ref}', '--grant-file', '{param:grantFile}'],
      env: { FLOWBENCH_TOOLS_GATEWAY_URL: s.gatewayUrl },
    },
  };
}

/** The `run-ask` profile: questions about a run, and its pace set in the person's words. */
export function runTalkProfile(root: string): { description: string; needsRef: true; instructions: string; servers: string[]; allow: string[] } {
  return {
    description: 'Questions about a run, beside it',
    needsRef: true,
    instructions: join(root, 'packages', 'stack', 'profiles', 'run-ask.md'),
    servers: [RUN_SERVER],
    allow: [RUN_SERVER],
  };
}
