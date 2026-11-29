/** One glyph + hue per entity type and block kind (docs/03-product-design.md §4.2). The hue is a
 *  CSS token and only ever colours the glyph; text stays --fg. No glyph appears twice across
 *  ENTITY, STEP and ICON (ui/icons.ts); every `word` is singular (test/ui/glyphs.test.ts). */
import type { ConnectionKind, StepKind } from '@flowbench/schema';

export type EntityKind = 'agent' | 'skill' | 'rule' | 'artifact' | 'script';
export type RefKind = EntityKind | 'workflow' | 'step';

export interface TypeMeta {
  glyph: string;
  hue: string;
  word: string;
  plural: string;
}

export const ENTITY: Record<EntityKind | 'workflow', TypeMeta> = {
  agent: { glyph: '◉', hue: 'var(--t-agent)', word: 'Agent', plural: 'Agents' },
  skill: { glyph: '✦', hue: 'var(--t-skill)', word: 'Skill', plural: 'Skills' },
  rule: { glyph: '§', hue: 'var(--t-rules)', word: 'Rule', plural: 'Rules' },
  artifact: { glyph: '▤', hue: 'var(--t-artifact)', word: 'Artifact type', plural: 'Artifact types' },
  script: { glyph: '›_', hue: 'var(--t-script)', word: 'Script', plural: 'Scripts' },
  workflow: { glyph: '⧉', hue: 'var(--t-workflow)', word: 'Workflow', plural: 'Workflows' },
};

/** Library collection key per entity kind. */
export const COLLECTION = {
  agent: 'agents',
  skill: 'skills',
  rule: 'rules',
  artifact: 'artifacts',
  script: 'scripts',
} as const satisfies Record<EntityKind, string>;

export const STEP: Record<StepKind, TypeMeta> = {
  trigger: { glyph: '▶', hue: 'var(--t-trigger)', word: 'Trigger', plural: 'Triggers' },
  // A block that uses an agent: the agent's hue in a frame (◎), never the bare Library glyph.
  agent: { glyph: '◎', hue: 'var(--t-agent)', word: 'Agent step', plural: 'Agent steps' },
  // A block that runs a Library script (›_): a shell prompt; pass/fail reads its exit code ($?).
  script: { glyph: '$_', hue: 'var(--t-script)', word: 'Script', plural: 'Scripts' },
  check: { glyph: '$?', hue: 'var(--t-script)', word: 'Script · pass/fail', plural: 'Scripts · pass/fail' },
  gate: { glyph: '◆', hue: 'var(--t-gate)', word: 'Gate', plural: 'Gates' },
  // A workflow used as a block (glossary: Sub-workflow); ⧉ stays the workflow itself.
  workflow: { glyph: '⊞', hue: 'var(--t-workflow)', word: 'Sub-workflow', plural: 'Sub-workflows' },
  end: { glyph: '■', hue: 'var(--t-end)', word: 'End', plural: 'Ends' },
};

/** Palette order (§3.2). */
export const PALETTE: StepKind[] = ['trigger', 'agent', 'script', 'check', 'gate', 'workflow', 'end'];

export const WIRE: Record<ConnectionKind, { word: string; hint: string }> = {
  handoff: { word: 'Hand-off', hint: 'Passes an artifact on; the receiver starts when its inputs are in' },
  dispatch: { word: 'Dispatch', hint: 'Starts one or more new instances of the receiver and waits' },
  message: { word: 'Message', hint: 'A note to a running step; never starts it' },
  after: { word: 'After', hint: 'Order only: no artifact' },
  loop: { word: 'Loop', hint: 'Go back and try again, up to a number of attempts' },
};

export const isEntityKind = (k: string): k is EntityKind => k in COLLECTION;
