import { stringify } from 'yaml';

const OPTS = { lineWidth: 0, indent: 2, defaultStringType: 'PLAIN', defaultKeyType: 'PLAIN' } as const;

/**
 * One YAML mapping entry `key: value` (possibly several lines for lists and maps), without a
 * trailing newline. Keys of nested maps keep the order given. Strings that YAML would
 * misread are quoted by the `yaml` package.
 */
export function yamlField(key: string, value: unknown): string {
  return stringify({ [key]: value }, OPTS).replace(/\n$/, '');
}

export type FrontmatterEntry = readonly [key: string, value: unknown];

/**
 * A `---` fenced YAML frontmatter block with keys in exactly the given order. Entries whose
 * value is undefined are skipped. Returns text ending in "---\n".
 */
export function frontmatter(entries: readonly FrontmatterEntry[]): string {
  const body = entries.filter(([, v]) => v !== undefined).map(([k, v]) => yamlField(k, v));
  return ['---', ...body, '---'].join('\n') + '\n';
}
