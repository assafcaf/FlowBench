/**
 * The scripted end-to-end build: the minimal example workflow, from an empty folder, with
 * MCP tool calls only. skills/flowbench-author/example.workflow.json is its output (a test
 * keeps them equal), so the skill's example is proven buildable by the tools.
 */
export const MINIMAL_CALLS: Array<[tool: string, args: Record<string, unknown>]> = [
  ['new_workflow', { name: 'review-loop', description: 'Turn a request into a tested change that a human approves.', rootName: 'Review loop', argumentHint: '<request>' }],
  ['add_library_entry', { kind: 'artifact', entry: { name: 'request', description: 'What to change, in words', format: 'markdown' } }],
  ['add_library_entry', { kind: 'artifact', entry: { name: 'change', description: 'The code change', format: 'diff' } }],
  ['add_library_entry', { kind: 'artifact', entry: { name: 'report', description: 'Why the tests failed', format: 'markdown' } }],
  ['add_library_entry', { kind: 'script', entry: { name: 'run-tests', description: 'Runs the tests; exit 0 = pass', runtime: 'bash', body: 'set -euo pipefail\nnpm test\n' } }],
  [
    'add_library_entry',
    {
      kind: 'agent',
      entry: {
        name: 'coder',
        description: 'Makes a small, tested code change',
        system: 'You make the smallest change that does what the request asks, with a test for it.',
        model: 'sonnet',
        tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'],
      },
    },
  ],
  [
    'add_step',
    {
      kind: 'agent', name: 'Code', agent: 'coder',
      task: 'Make the change the request asks for. If a test report comes back, fix what it names.',
      inputs: [{ name: 'request', artifact: 'request' }], outputs: [{ name: 'change', artifact: 'change' }],
    },
  ],
  ['add_step', { kind: 'check', name: 'Tests pass?', id: 'tests', script: 'run-tests' }],
  ['add_step', { kind: 'gate', name: 'Approve change', id: 'approve', question: 'Ship this change?' }],
  ['connect', { from: 'start.request', to: 'code.request' }],
  ['connect', { from: 'code.change', to: 'tests.in' }],
  ['connect', { from: 'tests.pass', to: 'approve.change' }],
  ['set_loop', { from: 'tests.fail', to: 'code.request', maxAttempts: 3 }],
  ['connect', { from: 'approve.approve', to: 'done.change' }],
  ['connect', { from: 'approve.reject', to: 'code.request', kind: 'loop', maxAttempts: 2 }],
  ['update_step', { step: 'code', set: { doneWhen: [{ text: 'The tests pass', judgedBy: 'tests' }, { text: 'A human approves the change', judgedBy: 'approve' }] } }],
];
