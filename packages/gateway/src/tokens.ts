/**
 * Access tokens (GW2), as whoever runs the Gateway issues them: `token create <person>` prints a
 * new token once (only its digest is kept), `token revoke <person>` revokes every token of theirs
 * and ends their sessions. The command line (`cli.ts`) is only the wiring around this.
 */
import { Person, check, fail, ok, type Result } from '@flowbench/contracts';
import type { GatewayStore } from './store.js';

export const TOKEN_USAGE = 'Usage: flowbench-gateway token create <person> | token revoke <person>';

/** A new access token: `fbt_` and 256 random bits, URL-safe. The prefix lets a secret scanner find a leaked one. */
export const accessToken = (random: () => string): string => `fbt_${random()}`;

/** Do one token command; what to print. */
export function tokenCommand(args: readonly string[], store: GatewayStore, random: () => string, now: number): Result<string> {
  const [noun, verb, name, ...rest] = args;
  if (noun !== 'token' || name === undefined || rest.length > 0) return fail('invalid', TOKEN_USAGE);
  const person = check(Person, name);
  if (!person.ok) return person;
  if (verb === 'create') {
    const token = accessToken(random);
    store.issue(person.value, token, now);
    return ok(`${token}\n\nThe access token of ${person.value}. It is shown only now: give it to them, then forget it.`);
  }
  if (verb === 'revoke') {
    const n = store.revoke(person.value, now);
    return ok(n === 0 ? `${person.value} had no token to revoke.` : `Revoked ${String(n)} token${n === 1 ? '' : 's'} of ${person.value}, and ended their sessions.`);
  }
  return fail('invalid', TOKEN_USAGE);
}
