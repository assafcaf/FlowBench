/**
 * Signing an agent in through the protocol (ACP `authMethods`, `authenticate`), knowing no agent by
 * name. An agent may announce sign-in methods of type `env_var`: it signs in with variables of its
 * environment, but only when the client asks it to (`authenticate {methodId}`); a variable that is
 * merely set signs nothing in (codex-acp 0.16.0 answers `session/new` with `auth_required` until
 * it is asked). So the engine asks, and only where the agent refused a session for want of a
 * sign-in: a sign-in the person made themselves (a login file, the agent's own login) is never
 * replaced by a variable. See docs/assumptions.md AC21.
 */
import type { InitializeResponse, NewSessionResponse } from '@agentclientprotocol/sdk';

/** The JSON-RPC code ACP gives `authRequired`: the agent needs a sign-in before it can work. */
export const AUTH_REQUIRED_CODE = -32000;

/** A sign-in method an agent announced that reads variables of its environment (ACP `env_var`). */
export interface EnvSignIn {
  id: string;
  name: string;
  vars: string[];
}

/** The methods an agent announced, as people read them: by name, and for `env_var` by the variables it reads. */
export interface SignInMethods {
  env: EnvSignIn[];
  /** The names of its other methods (e.g. "Login with ChatGPT"), for the message that says how to sign it in. */
  others: string[];
}

/**
 * The sign-in methods in an `initialize` answer. `env_var` is read from the wire as it stands
 * (an unstable part of ACP in the SDK we pin, so its types do not name it): a method with no id
 * or no variable names is no `env_var` method.
 */
export function signInMethods(init: InitializeResponse): SignInMethods {
  const env: EnvSignIn[] = [];
  const others: string[] = [];
  const announced: readonly unknown[] = init.authMethods ?? [];
  for (const m of announced) {
    if (!isRecord(m) || typeof m['id'] !== 'string' || m['id'] === '') continue;
    const name = typeof m['name'] === 'string' && m['name'] !== '' ? m['name'] : m['id'];
    const vars = m['type'] === 'env_var' && Array.isArray(m['vars']) ? m['vars'].flatMap((v: unknown) => (isRecord(v) && typeof v['name'] === 'string' && v['name'] !== '' ? [v['name']] : [])) : [];
    if (vars.length > 0) env.push({ id: m['id'], name, vars });
    else others.push(name);
  }
  return { env, others };
}

/** The first `env_var` method whose variables are all set (not empty) in `env`, in the order the agent announced them. */
export function usableSignIn(methods: SignInMethods, env: Readonly<Record<string, string | undefined>>): EnvSignIn | undefined {
  return methods.env.find((m) => m.vars.every((v) => (env[v] ?? '') !== ''));
}

/** How to sign this agent in, from what it announced: the variables it reads, then its other methods. */
export function signInHelp(methods: SignInMethods): string {
  const vars = [...new Set(methods.env.flatMap((m) => m.vars))];
  const ways = [...(vars.length > 0 ? [`set ${orList(vars)} for the engine (.env, or a secret in Settings › Runs)`] : []), ...(methods.others.length > 0 ? [`sign in with ${orList(methods.others.map((n) => `"${n}"`))} (docs/docker.md, "Sign in")`] : [])];
  return ways.length > 0 ? ways.join(', or ') : 'sign it in (docs/docker.md, "Sign in")';
}

/** Whether an agent's answer is ACP's `authRequired`. */
export function isAuthRequired(e: unknown): boolean {
  return isRecord(e) && e['code'] === AUTH_REQUIRED_CODE;
}

/** What opening a session did: the session, and the `env_var` method the engine signed in with first, if it did. */
export interface Opened {
  session: NewSessionResponse;
  signedInWith?: EnvSignIn;
}

/**
 * Opens a session (`open`). Where the agent refuses it for want of a sign-in and announced an
 * `env_var` method whose variables are all set, asks it to sign in with that method once
 * (`authenticate`) and opens it again. Any other refusal, or a second one, is thrown as it came.
 */
export async function openSignedIn(open: () => Promise<NewSessionResponse>, authenticate: (methodId: string) => Promise<unknown>, methods: SignInMethods, env: Readonly<Record<string, string | undefined>>): Promise<Opened> {
  try {
    return { session: await open() };
  } catch (e) {
    const use = isAuthRequired(e) ? usableSignIn(methods, env) : undefined;
    if (use === undefined) throw e;
    await authenticate(use.id);
    return { session: await open(), signedInWith: use };
  }
}

function orList(xs: readonly string[]): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1] ?? ''}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
