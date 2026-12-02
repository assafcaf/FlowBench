/**
 * What the generator writes: the part of `flowbench.workflow/v1` it uses, typed exactly, so no
 * generated value needs a cast. These are the generator's own shapes, not a second definition of
 * the format: every file it makes is proven by the real validator and compiler (test/gen.test.ts,
 * over hundreds of seeds and every profile). Assumption T1 in docs/assumptions.md.
 */
export interface GenPort {
  name: string;
  artifact: string;
}

export type GenStep =
  | { id: string; kind: 'trigger'; name: string; on: 'called'; outputs: GenPort[] }
  | { id: string; kind: 'trigger'; name: string; on: 'manual'; command: string; outputs: GenPort[] }
  | { id: string; kind: 'agent'; name: string; agent: string; task: string; inputs: GenPort[]; outputs: GenPort[]; canAskHuman?: true }
  | { id: string; kind: 'check'; name: string; script: string; args: string[] }
  | { id: string; kind: 'gate'; name: string; question: string; decisions: string[]; inputs: GenPort[] }
  | { id: string; kind: 'script'; name: string; script: string; args: string[]; inputs: GenPort[]; outputs: GenPort[] }
  | { id: string; kind: 'workflow'; name: string; workflow: string; inputs: GenPort[]; outputs: GenPort[] }
  | { id: string; kind: 'end'; name: string; result: 'success' | 'failure'; inputs: GenPort[] };

export interface GenEnd {
  step: string;
  port: string;
}

export type GenConnection =
  | { id: string; kind: 'handoff'; from: GenEnd; to: GenEnd }
  | { id: string; kind: 'loop'; from: GenEnd; to: GenEnd; maxAttempts: number; onExhausted?: string }
  | { id: string; kind: 'dispatch'; from: GenEnd; to: GenEnd; forEach: string; fanOut: number; join: 'first' | 'all' };

export interface GenWorkflow {
  id: string;
  name: string;
  description: string;
  steps: GenStep[];
  connections: GenConnection[];
}

export interface GenAgent {
  name: string;
  description: string;
  system: string;
  model: string;
  tools: string[];
  workspace?: 'worktree';
}

export interface GenArtifact {
  name: string;
  description: string;
  format: 'markdown';
  path: string;
  items?: string;
}

export interface GenScript {
  name: string;
  description: string;
  runtime: 'bash';
  body: string;
}

export interface GenFile {
  format: 'flowbench.workflow/v1';
  harness: { name: string; version: string; description: string };
  params: [];
  library: { agents: GenAgent[]; skills: []; rules: []; artifacts: GenArtifact[]; scripts: GenScript[] };
  workflows: GenWorkflow[];
  root: 'main';
}
