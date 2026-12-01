/** Names for new things: slugs, port names, a free variant of a taken name. Pure. */

/** Turn any text into a slug (lower-case letters, digits, dashes; starts with a letter; ≤ 48). */
export function slugify(text: string, fallback = 'item'): string {
  let s = text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!/^[a-z]/.test(s)) s = s ? `${fallback}-${s}` : fallback;
  return s.slice(0, 48).replace(/-+$/, '');
}

/** Turn any text into a port name (lower-case letters, digits, underscores; ≤ 32). */
export function portify(text: string, fallback = 'port'): string {
  let s = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(s)) s = s ? `${fallback}_${s}` : fallback;
  return s.slice(0, 32);
}

/** `base` when it is free, else `base-2`, `base-3`… (`sep` between). */
export function uniqueName(base: string, taken: Iterable<string>, sep = '-'): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) {
    const cand = `${base}${sep}${i}`;
    if (!set.has(cand)) return cand;
  }
}

/** "code-reviewer" → "Code reviewer". */
export function titleCase(slug: string): string {
  const s = slug.replace(/[-_]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A port name for an artifact type: "bug-report" → "bug_report". */
export const portFor = (artifact: string): string => artifact.replace(/-/g, '_').slice(0, 32);
