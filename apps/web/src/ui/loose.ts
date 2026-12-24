/**
 * A loose step (ADR-0068): an agent step with a done-when and a turn limit, the order of the work
 * left to its agent. Derived from the step and its agent, never stored; the canvas marks it and the
 * inspector says it in one line.
 */
export const looseWords = (l: { turns: number; from: 'step' | 'agent' }): string =>
  `Own order · ≤${String(l.turns)} turns: works toward its Done when criteria in its own order, within ${String(l.turns)} turns${l.from === 'agent' ? " (the agent's limit)" : ''}.`;

/** The marker's short text on the canvas card: the bound alone (no loop glyph: loops are wires). */
export const looseMark = (l: { turns: number }): string => `≤${String(l.turns)} turns`;
