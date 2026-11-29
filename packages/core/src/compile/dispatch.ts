/**
 * How an orchestrator starts an agent step: the only prose that differs between targets
 * (docs/research/harness-targets.md §3.1). `native` is Claude Code's Agent tool and
 * SendMessage; `exec` runs `fb.sh dispatch`, which launches the step headless through the
 * target's launcher and prints the step's REPORT line.
 */
const code = (s: string) => '`' + s + '`';
const fbc = (args: string) => code(`fb.sh ${args}`);

export interface DispatchOne {
  agent: string;
  /** Agent-tool name (native) / instance name in REPORT lines. */
  me: string;
  key: string;
  job: string;
  /** "Run $RUN. Job: …" (native prompt). */
  prompt: string;
}

export interface Dispatcher {
  mode: 'native' | 'exec';
  /** Bullets of "How to run this workflow" about dispatching and answering agents. */
  howTo(): string[];
  /** Start one agent step. */
  one(d: DispatchOne): string;
  /** Start one instance per item of `list` (already formatted), at most `max` at once; the
   *  second line is the batch rule (native) or the options (exec). */
  each(d: DispatchOne & { list: string; items: string; match?: string; rel?: string; max: number; first: boolean; doneKey: string }): string[];
  /** Row: a worktree agent reported DONE without its branch. */
  noBranch(d: DispatchOne): string;
  /** Row: the agent asked the user something. */
  ask(d: DispatchOne): string;
  /** Row: the last line is not a REPORT line. */
  anythingElse(): string;
  /** Row of the itemized table for an item done in an earlier session (exec only). */
  skipped?(key: string): { line: string; text: string };
  /** A live message from this step: how it reaches its receiver. */
  liveNote(to: string): string;
  /** A stage with several steps. */
  parallel(n: number, names: string): string;
  /** The extra line for a stage whose agents talk to each other (native only). */
  talkNames(): string | undefined;
  /** Re-dispatch an agent after a merge conflict (the middle of the merge-loop row). */
  redispatch(agent: string, who: string, retry: string): string;
  /** Run a skill in this session. */
  useSkill(skill: string, args: string): string;
}

export const nativeDispatcher: Dispatcher = {
  mode: 'native',
  howTo: () => [
    '- An agent ends with one REPORT line. Act on it as its step says. After you SendMessage an agent, wait for its next REPORT line and act on that one.',
    '- Every Agent-tool name must be new in this session: when you already used the name a step gives, add `-a2`, `-a3`, … (the next unused number). Once an agent has reported DONE or BLOCKED, never SendMessage it again: dispatch a new one.',
  ],
  one: (d) => `Dispatch the \`${d.agent}\` agent (Agent tool, name \`${d.me}\`) with the prompt \`${d.prompt}\`.`,
  each: (d) => [
    `For each item \`<n>\`, dispatch the \`${d.agent}\` agent (Agent tool, name \`${d.me}\`) with the prompt \`${d.prompt}\`.`,
    `   At most ${d.max} at once: dispatch a batch of up to ${d.max} in one message, wait for all of its reports, then the next batch.`,
  ],
  noBranch: () => 'SendMessage it once: "Commit your change on your branch and report again with branch=<your branch>.", then wait for its next REPORT line',
  ask: () => 'Ask the user the question word for word and wait for the answer. Send the answer to it with SendMessage, then wait for its next REPORT line and act on that.',
  anythingElse: () => 'SendMessage it once: "End with your REPORT line.", then wait for its next REPORT line. If that has none either, treat it as BLOCKED',
  liveNote: (to) => `While it runs, it may message "${to}" (SendMessage plus the run channel); this is best effort, as "${to}" may finish first. You need not relay these notes.`,
  parallel: (n, names) => `Start these ${n} steps in one message: ${names}. Go on to the next stage when all of them are done.`,
  talkNames: () => 'Some of them talk to each other: choose every Agent-tool name of this stage first, so that each `Talk to:` line can name its partners.',
  redispatch: (agent, who, retry) => `dispatch the \`${agent}\` agent for ${who} again, with a new name and its prompt plus the line \`${retry}\`, and act on its last line as above`,
  useSkill: (skill, args) => `Use the Skill tool on \`${skill}\` with the arguments ${args}`,
};

/** `fb.sh dispatch` (exec mode). Retry and Talk lines become `--line` options. */
export const execDispatcher: Dispatcher = {
  mode: 'exec',
  howTo: () => [
    `- An agent step runs headless: ${fbc('dispatch $RUN <key> <agent> <job> …')} starts it, waits for it and prints its last REPORT line (\`REPORT <name> BLOCKED no REPORT line\` when it ended without one). Act on that line as its step says. Never start an agent any other way.`,
    '- To add a line to a step\'s prompt (such as a `Retry <k>/<max> · loop <loop>` line), pass it to `fb.sh dispatch` as `--line "<the line>"`.',
  ],
  one: (d) => `Run ${fbc(`dispatch $RUN ${d.key} ${d.agent} ${d.job}`)}; it prints the agent's last line.`,
  each: (d) => [
    `Run ${fbc(`dispatch $RUN ${d.key} ${d.agent} ${d.job} --each ${d.rel ?? d.list}${d.match ? ` --match '${d.match}'` : ''} --max ${d.max}${d.first ? ' --first' : ''}`)}: it starts one \`${d.agent}\` per item (\`${d.me}\`), at most ${d.max} at once, and prints one REPORT line per item, in item order.`,
    `   It skips each item that ${fbc('state $RUN')} lists as \`STEP ${d.doneKey} done\` and prints \`SKIPPED ${d.doneKey}\` for it instead. To run one item again, add \`--item <n>\`.`,
  ],
  noBranch: (d) => `run the same ${code('fb.sh dispatch')} line again${d.me.includes('<n>') ? ' with `--item <n>`' : ''} and \`--answer "Commit your change on your branch and report again with branch=<your branch>."\`, then act on its new last line`,
  ask: (d) => `Ask the user the question word for word and wait for the answer. Then run the same ${code('fb.sh dispatch')} line again${d.me.includes('<n>') ? ' with `--item <n>`' : ''} and \`--answer "<their answer>"\`: it resumes the agent's session with the answer. Act on its new last line.`,
  anythingElse: () => 'treat it as BLOCKED',
  skipped: (key) => ({ line: `SKIPPED ${key}`, text: 'done in an earlier session: nothing to do' }),
  liveNote: (to) => `It may leave notes for "${to}" in the run channel while both run; "${to}" reads them when it next checks its inbox. You need not relay them.`,
  parallel: (n, names) => `Run these ${n} steps one after another, in this order: ${names}. Go on to the next stage when all of them are done.`,
  talkNames: () => undefined,
  redispatch: (agent, who, retry) => `run its ${code('fb.sh dispatch')} line again for ${who} (agent \`${agent}\`) with \`--line "${retry}"\`, and act on its last line as above`,
  useSkill: (skill, args) => `Read the skill \`${skill}\` (\`.agents/skills/${skill}/SKILL.md\`) and follow it with the arguments ${args}`,
};
