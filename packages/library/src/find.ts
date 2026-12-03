/**
 * Find over the Library's own entities (`find.entities`, LIB30–LIB33). Words, not meaning: a search
 * is a few words, and an entity matches when every word is found in its name or its description,
 * whole or as the start of a word (so a word being typed already finds). A word in the name counts
 * more than one in the description, a whole word more than its start, and the whole name most.
 * Pure and deterministic: the same entities and words always rank the same (L14).
 */
import { ENTITY_KINDS, type EntityHit, type EntitySummary, type FindReason } from '@flowbench/contracts';

/** How much each kind of match weighs. */
export const WEIGHTS = { wholeName: 8, nameWord: 4, namePrefix: 2, descriptionWord: 1.5, descriptionPrefix: 1 } as const;

/** The longest query word kept, and the most words read from one search (L14). */
const MAX_WORDS = 20;
const SNIPPET = 160;

/** The words of a text, lower case, in order: letters and digits of any script. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

interface Found {
  score: number;
  name: Set<string>;
  description: Set<string>;
}

/** How one query word matches an entity: its weight and where, or undefined when it is in neither field. */
function matchWord(q: string, name: string, nameWords: readonly string[], descWords: readonly string[]): { score: number; field: 'name' | 'description'; word: string } | undefined {
  if (nameWords.includes(q)) return { score: WEIGHTS.nameWord, field: 'name', word: q };
  const np = nameWords.find((w) => w.startsWith(q));
  if (np !== undefined) return { score: WEIGHTS.namePrefix, field: 'name', word: np };
  if (descWords.includes(q)) return { score: WEIGHTS.descriptionWord, field: 'description', word: q };
  const dp = descWords.find((w) => w.startsWith(q));
  if (dp !== undefined) return { score: WEIGHTS.descriptionPrefix, field: 'description', word: dp };
  return name.includes(q) ? { score: WEIGHTS.namePrefix / 2, field: 'name', word: q } : undefined;
}

function found(query: readonly string[], whole: string, e: EntitySummary): Found | undefined {
  const nameWords = wordsOf(e.name);
  const descWords = wordsOf(e.description);
  const f: Found = { score: e.name === whole ? WEIGHTS.wholeName : 0, name: new Set(), description: new Set() };
  for (const q of query) {
    const m = matchWord(q, e.name, nameWords, descWords);
    if (m === undefined) return undefined;
    f.score += m.score;
    f[m.field].add(m.word);
  }
  return f;
}

/** About SNIPPET characters of `text` around its first word in `marks`, cut at word edges. */
export function snippetOf(text: string, marks: ReadonlySet<string>): string {
  if (text.length <= SNIPPET) return text;
  const lower = text.toLowerCase();
  let at = 0;
  for (const m of marks) {
    const i = lower.search(new RegExp(`(?<![\\p{L}\\p{N}])${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'));
    if (i >= 0) {
      at = i;
      break;
    }
  }
  const start = Math.max(0, text.lastIndexOf(' ', Math.max(0, at - SNIPPET / 3)) + 1);
  const end = Math.min(text.length, start + SNIPPET);
  const cut = text.slice(start, end);
  const edge = end < text.length ? cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)) : cut;
  return `${start > 0 ? '…' : ''}${edge}${end < text.length ? '…' : ''}`;
}

/** The entities that hold every word of `query`, best first, at most `limit`. Ties go by kind, then name. */
export function findEntities(query: string, entities: readonly EntitySummary[], limit: number): EntityHit[] {
  const words = [...new Set(wordsOf(query))].slice(0, MAX_WORDS);
  if (words.length === 0) return [];
  const whole = words.join('-');
  const hits: EntityHit[] = [];
  for (const e of entities) {
    const f = found(words, whole, e);
    if (f === undefined) continue;
    const reasons: FindReason[] = [];
    if (f.name.size > 0 || f.score >= WEIGHTS.wholeName) reasons.push({ label: 'Name', marks: [...(f.name.size > 0 ? f.name : new Set([e.name]))] });
    if (f.description.size > 0) reasons.push({ label: 'Description', snippet: snippetOf(e.description, f.description), marks: [...f.description] });
    hits.push({ ...e, score: f.score, reasons });
  }
  const order = (k: EntitySummary['kind']) => ENTITY_KINDS.indexOf(k);
  hits.sort((a, b) => b.score - a.score || order(a.kind) - order(b.kind) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return hits.slice(0, limit);
}
