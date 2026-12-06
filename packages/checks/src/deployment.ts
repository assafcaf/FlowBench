/**
 * The deployment shape is versioned (ADR-0055 item 5, rule A9): the compose files, the variables
 * they set and the folders they mount are a contract between a checkout and the stack it started.
 * Any change to compose*.yaml or .env*.example bumps `DEPLOYMENT_VERSION`
 * (packages/service-node/src/deployment.ts), and compose.yaml passes the same number to every service
 * (`x-deployment`), so a service whose code expects another setup refuses to serve and says so.
 *
 * Pure: the texts come in, findings go out.
 */
import type { Finding } from './findings.js';

/** Where the version lives, and the files whose change bumps it. */
export const DEPLOYMENT_FILE = 'packages/service-node/src/deployment.ts';
export const DEPLOYMENT_SHAPE = (name: string): boolean => /^compose.*\.ya?ml$/u.test(name) || /^\.env.*\.example$/u.test(name);

/** What main had: its text, nothing (a new file), or why it could not be read. */
export type OnMain = { text: string } | { absent: true } | { unreadable: string };

export interface DeploymentInput {
  /** `DEPLOYMENT_FILE` in this tree, and on main. */
  readonly source: string | undefined;
  readonly baseSource: OnMain;
  /** compose.yaml in this tree. */
  readonly compose: string | undefined;
  /** Each deployment-shape file of this tree's root (`DEPLOYMENT_SHAPE`), with main's text. */
  readonly files: readonly { readonly path: string; readonly now: string; readonly base: OnMain }[];
}

/** `DEPLOYMENT_VERSION` in its source, or undefined. */
export function deploymentVersion(source: string): number | undefined {
  const m = /^export const DEPLOYMENT_VERSION = (\d+);$/mu.exec(source);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

/** compose.yaml's `x-deployment` value, or undefined. */
export function composeVersion(compose: string): number | undefined {
  const m = /^x-deployment:\s*&deployment\s*"?(\d+)"?\s*$/mu.exec(compose);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

export function checkDeployment(i: DeploymentInput): Finding[] {
  if (i.source === undefined) return [];
  const version = deploymentVersion(i.source);
  if (version === undefined) return [{ rule: 'A9', where: DEPLOYMENT_FILE, message: 'names no DEPLOYMENT_VERSION as "export const DEPLOYMENT_VERSION = <n>;".' }];
  const out: Finding[] = [];
  if (i.compose !== undefined) {
    const set = composeVersion(i.compose);
    if (set !== version)
      out.push({ rule: 'A9', where: 'compose.yaml', message: `sets up deployment ${set === undefined ? '(none: no x-deployment anchor)' : String(set)}, but DEPLOYMENT_VERSION is ${String(version)}. Make x-deployment "${String(version)}".` });
  }
  if ('unreadable' in i.baseSource) return [...out, { rule: 'A9', where: DEPLOYMENT_FILE, message: i.baseSource.unreadable }];
  // the version is new on this branch: there is nothing on main to compare with
  if ('absent' in i.baseSource) return out;
  const was = deploymentVersion(i.baseSource.text);
  if (was === undefined) return out;
  if (version < was) return [...out, { rule: 'A9', where: DEPLOYMENT_FILE, message: `goes back from deployment ${String(was)} (main) to ${String(version)}. A deployment version only rises.` }];
  const changed = i.files.filter((f) => !('text' in f.base) || f.base.text !== f.now).map((f) => f.path);
  if (changed.length > 0 && version === was)
    out.push({
      rule: 'A9',
      where: DEPLOYMENT_FILE,
      message: `${changed.join(', ')} changed since main, but DEPLOYMENT_VERSION is still ${String(version)}. Bump it to ${String(version + 1)}, and compose.yaml's x-deployment with it, so a stack started with the old setup says to start again.`,
    });
  return out;
}
