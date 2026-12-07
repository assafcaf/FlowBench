/**
 * A problem's message is a sentence for a person; its compile rule is a field (`rule`), never part
 * of the text (QA, rule codes in visible text). Problems a compiler wrote before the field existed
 * begin "F31: …"; read as kept, the code moves to `rule`, so every reader gets the sentence alone.
 */
import type { Problem } from '@flowbench/contracts';

/** A rule id as compilers write them: one or two capitals, then digits (`S0`, `F31`, `T10`, `GA18`). */
const PREFIXED = /^([A-Z]{1,2}\d{1,3}): ([\s\S]+)$/;

/** `p` with its message the sentence alone, and a leading "<rule>: " moved to `rule`. */
export function sentenceOf<P extends Problem>(p: P): P {
  const m = PREFIXED.exec(p.message);
  if (m === null) return p;
  const [, rule, message] = m;
  if (rule === undefined || message === undefined) return p;
  return { ...p, message, ...(p.rule === undefined ? { rule } : {}) };
}
