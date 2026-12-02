/** fb.sh, the harness's runtime entry (`.flowbench/bin/fb.sh`): how generated text calls it, the
 *  permission rules that let agents run it (and only it), and its state keys. */
import type { Slug } from '@flowbench/schema';
import { code, decap, oneLine } from '../text/prose.js';

export const FB = 'bash .flowbench/bin/fb.sh';
export const FB_ALLOW = 'Bash(bash .flowbench/bin/fb.sh *)';

/** Agents in a worktree read their branch name with this (fb.sh integrate needs it). */
export const BRANCH_CMD = 'git branch --show-current';
export const BRANCH_ALLOW = `Bash(${BRANCH_CMD})`;
/** A worktree agent sent back after a conflict merges its earlier branch into its new one. */
export const MERGE_ALLOW = 'Bash(git merge *)';
/** fb.sh runs only the harness's own files (it checks them against the lock), and no agent may
 *  edit them: an edited script run through the allowlisted fb.sh would bypass every deny rule. */
export const HARNESS_DENY = ['Edit(.flowbench/**)', 'Write(.flowbench/**)'];
/** How often an item whose branch conflicts at integrate goes back to its owner. */
export const MERGE_TRIES = 2;

/** fb.sh state key of a step or loop: `<workflow>.<id>` (slugs never hold a dot). */
export const keyOf = (wf: Slug, id: Slug): string => `${wf}.${id}`;

/** `fb.sh <args>` as a code span, in prose that says once that `fb.sh` is short for `FB`. */
export const fbc = (args: string): string => code(`fb.sh ${args}`);

/** The line prose gets for a target param it uses: where to read it, and whether it may be empty. */
export const paramLine = (p: { name: string; description: string; optional?: boolean }): string =>
  `\`${p.name}\` differs per repository (${decap(oneLine(p.description))}): print it with \`${FB} config ${p.name}\`.${p.optional ? ' It may be empty in a repository: then there is nothing to do for it.' : ''}`;
