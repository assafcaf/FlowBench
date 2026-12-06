/**
 * What every FlowBench service does when it starts and while it serves (docs/engineering-standard.md,
 * rule A5): it proves the Node runtime it runs on, it reads its configuration from the
 * environment and proves it before serving, and it answers two health probes.
 *
 * Nothing here reads `process`: the composition root of each service passes in
 * `process.versions.node` and `process.env`, so these checks are pure and tested on their own.
 */
import { z } from 'zod';
import { ContractVersion, fail, issuesText, ok, type Result } from './envelope.js';

/**
 * The oldest Node release FlowBench runs on (ADR-0009). `scripts/check-stack.mjs` keeps it equal to
 * `engines.node` in every package.json and to the minimum Node in CI.
 */
export const NODE_MINIMUM = '24.11.0';

/** A Node release version, `major.minor.patch`. A nightly or other pre-release is not a release. */
const RELEASE = /^(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)$/;

function release(v: string): readonly [number, number, number] | undefined {
  const g = RELEASE.exec(v)?.groups;
  const major = g?.['major'];
  const minor = g?.['minor'];
  const patch = g?.['patch'];
  if (major === undefined || minor === undefined || patch === undefined) return undefined;
  return [Number(major), Number(minor), Number(patch)];
}

/**
 * Prove the runtime: `actual` is `process.versions.node` (no leading "v"). A version that is not a
 * plain release, or is older than `minimum`, is refused, naming both.
 */
export function checkRuntime(actual: string, minimum: string = NODE_MINIMUM): Result<string> {
  const want = release(minimum);
  if (want === undefined) return fail('invalid', `The minimum Node version "${minimum}" is not a release version (major.minor.patch).`);
  const have = release(actual);
  if (have === undefined) return fail('incompatible', `Node ${actual} is not a release version. FlowBench runs on Node ${minimum} or a later release.`, { actual, minimum });
  const [hMajor, hMinor, hPatch] = have;
  const [wMajor, wMinor, wPatch] = want;
  const older = hMajor !== wMajor ? hMajor < wMajor : hMinor !== wMinor ? hMinor < wMinor : hPatch < wPatch;
  if (older) return fail('incompatible', `Node ${actual} is older than ${minimum}. Install Node ${minimum} or later (see .nvmrc).`, { actual, minimum });
  return ok(actual);
}

/** One problem with one variable. It never holds the variable's value: a value may be a secret. */
export interface ConfigProblem {
  name: string;
  problem: string;
}

/**
 * Read a service's configuration from the environment and prove it against `schema` before the
 * service serves anything.
 *
 * - Only the variables the schema names are read, so nothing else in the environment leaks in.
 * - Every variable in `env` that starts with `prefix` must be one the schema names. A misspelt
 *   variable is refused, never silently ignored.
 * - Every problem is reported at once, by variable name only. No value appears in the answer,
 *   so a secret in a bad variable never reaches a log.
 */
export function readConfig<S extends z.ZodObject>(schema: S, env: Readonly<Record<string, string | undefined>>, prefix: string): Result<z.infer<S>> {
  if (prefix.length === 0) return fail('invalid', 'A service reads its configuration under its own prefix, such as FLOWBENCH_ENGINE_. The prefix is empty.');
  const names = Object.keys(schema.shape);
  const problems: ConfigProblem[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix)) problems.push({ name, problem: `is not under the service's prefix ${prefix}` });
  }
  for (const name of Object.keys(env)) {
    if (name.startsWith(prefix) && !names.includes(name)) problems.push({ name, problem: 'is not a setting of this service (check the spelling)' });
  }
  const picked: Record<string, string> = {};
  for (const name of names) {
    const value = env[name];
    if (value !== undefined) picked[name] = value;
  }
  const r = schema.safeParse(picked);
  if (!r.success) {
    for (const issue of r.error.issues) problems.push({ name: issue.path.map(String).join('.') || 'the configuration', problem: issue.message });
  }
  if (problems.length > 0 || !r.success) {
    return fail('invalid', `The configuration is not valid: ${issuesText(problems.map((p) => ({ path: [p.name], message: p.problem })))}.`, { problems });
  }
  return ok(r.data);
}

/** The two probes every service answers over HTTP (Kubernetes conventions). */
export const HEALTH_PATHS = {
  /** The process is up and its event loop answers. It checks nothing else, so a restart is the cure only when this fails. */
  live: '/livez',
  /** The service can do its work now: its store opens, its contracts are met, its dependencies answer. */
  ready: '/readyz',
} as const;

/** One readiness check, by name. A failing check says why, in plain words. */
export const Probe = z.discriminatedUnion('ok', [
  z.object({ name: z.string().min(1), ok: z.literal(true) }),
  z.object({ name: z.string().min(1), ok: z.literal(false), reason: z.string().min(1) }),
]);
export type Probe = z.infer<typeof Probe>;

/**
 * The answer at `/readyz`: ready only when every check the service declares passes. `contracts`
 * names every contract the service speaks, with its version (ADR-0055), so a client compares majors
 * before it relies on one; a service from before ADR-0055 names none.
 */
export const Readiness = z.object({
  service: z.string().min(1),
  version: z.string().min(1),
  ready: z.boolean(),
  checks: z.array(Probe),
  contracts: z.array(ContractVersion).optional(),
  /** The commit the service's image was built from (ADR-0055 item 5); absent off containers. */
  build: z.string().min(1).max(80).optional(),
});
export type Readiness = z.infer<typeof Readiness>;

/**
 * Build the readiness answer. A service declares its checks in its failure model, and names the
 * contracts it speaks; the answer is ready when every check passes. Two checks with the same name are refused, because the
 * answer could not say which one failed. `build` is the commit the image was built from, when one is known.
 */
export function readiness(service: string, version: string, checks: readonly Probe[], contracts: readonly string[], build?: string): Result<Readiness> {
  const seen = new Set<string>();
  for (const c of checks) {
    if (seen.has(c.name)) return fail('invalid', `Two readiness checks are named "${c.name}". Give each check its own name.`);
    seen.add(c.name);
  }
  const named = z.array(ContractVersion).min(1).safeParse(contracts);
  if (!named.success) return fail('invalid', `A service names at least one contract it speaks, each as <service>/<major>.<minor>; it named ${contracts.length === 0 ? 'none' : contracts.join(', ')}.`);
  return ok({ service, version, ready: checks.every((c) => c.ok), checks: [...checks], contracts: named.data, ...(build !== undefined ? { build } : {}) });
}
