/**
 * Who a person's commit on a run's branch is by (ADR-0048 item 6, ADR-0049 amendment 2): as this
 * browser was given it last, when the repository's own git settings name nobody.
 */
import { KEYS, readText } from '../storage';

export type Author = { name: string; email: string };

/** A name and an address as git takes them (the engine proves them again): why not, or nothing. */
export function authorProblem(a: Author): string | undefined {
  if (!a.name.trim() || /[\r\n<>]/.test(a.name)) return 'Give your name for the commit.';
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(a.email.trim())) return 'Give the email address your commits use.';
  return undefined;
}

/** What this browser was given last time, if anything. */
export function savedAuthor(): Author {
  try {
    const v = JSON.parse(readText(KEYS.commitAuthor) ?? '{}') as Partial<Author>;
    return { name: typeof v.name === 'string' ? v.name : '', email: typeof v.email === 'string' ? v.email : '' };
  } catch {
    return { name: '', email: '' };
  }
}


/** The saved author when it is one git takes; else nothing (the repository's own settings then name the author). */
export function givenAuthor(): Author | undefined {
  const a = savedAuthor();
  return authorProblem(a) === undefined ? { name: a.name.trim(), email: a.email.trim() } : undefined;
}
