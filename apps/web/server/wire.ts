/**
 * What the web app's server answers besides the page, the same in development (Vite's dev
 * server, vite.config.ts) and in the image (server/main.ts, the built app):
 *
 * - `/__flowbench/gateway/*`: the door to the Gateway, with the person's session, which only this
 *   server holds (docs/cutover-spec.md). On when FLOWBENCH_GATEWAY_URL and FLOWBENCH_WEB_TOKEN_FILE
 *   are set; the Run dialog's start then goes to the engine through the Gateway.
 * - `/__flowbench/claude/*`: the Claude panel's and the Run dialog's server (packages/studio).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { engineInstall, enginePreflight, engineRuns, engineStart, gatewayDoor, readRepos, sessionKeeper, sessionPerson } from '@flowbench/stack';
import { readSecretFile } from '@flowbench/service-node';
import { claudeMiddleware, type EngineReader, type LaunchGrants } from '@flowbench/studio';

export type Middleware = (req: unknown, res: unknown, next: (e?: unknown) => void) => void;
export type Wired = {
  door: Middleware;
  start: ReturnType<typeof engineStart>;
  /** The Gateway's preflight (ADR-0048). */
  preflight: ReturnType<typeof enginePreflight>;
  /** Part 2b: install a version's harness on its own branch. */
  install: ReturnType<typeof engineInstall>;
  /** What continuing a run reads through the Gateway (docs/runs-update.md). */
  engine: EngineReader;
  /** ADR-0033: the Run dialog's routes passed on by the Gateway, with FLOWBENCH_WEB_LAUNCHER_KEY_FILE. */
  grants?: LaunchGrants;
};

export const servicesOn = (env: NodeJS.ProcessEnv = process.env): boolean => !!env.FLOWBENCH_GATEWAY_URL && !!env.FLOWBENCH_WEB_TOKEN_FILE;

/** The door and the engine's start and reads, through the Gateway. */
export function wireServices(report: (what: string, e: unknown) => void, env: NodeJS.ProcessEnv = process.env): Wired {
  const gateway = String(env.FLOWBENCH_GATEWAY_URL).replace(/\/$/, '');
  const tokenFile = String(env.FLOWBENCH_WEB_TOKEN_FILE);
  const posix = process.platform !== 'win32';
  const token = () => readSecretFile(tokenFile, posix);
  const keeper = sessionKeeper({ gateway, token });
  const repos = readRepos(env.FLOWBENCH_ENGINE_REPOS);
  // ADR-0044: the repositories folder; its git repositories are known by their folders' names
  const root = env.FLOWBENCH_REPOS_ROOT ? { root: env.FLOWBENCH_REPOS_ROOT } : {};
  const keyFile = env.FLOWBENCH_WEB_LAUNCHER_KEY_FILE;
  const grants: LaunchGrants | undefined = keyFile ? { key: () => readSecretFile(keyFile, posix), person: sessionPerson({ gateway, keeper }) } : undefined;
  return {
    ...(grants ? { grants } : {}),
    door: gatewayDoor({ prefix: '/__flowbench/gateway', gateway, token, keeper, report }) as Middleware,
    start: engineStart({ gateway, keeper, repos, ...root, random: () => randomBytes(6).toString('hex'), key: () => randomUUID() }),
    preflight: enginePreflight({ gateway, keeper, repos, ...root }),
    install: engineInstall({ gateway, keeper, repos, ...root }),
    engine: engineRuns({ gateway, keeper, repos, ...root }),
  };
}

/** The studio's handler, on the services when they are wired. */
export function claudeHandler(o: { model?: string; wired?: Wired }): (req: unknown, res: unknown, next: (e?: unknown) => void) => Promise<void> {
  const w = o.wired;
  return claudeMiddleware({ ...(o.model ? { model: o.model } : {}), ...(w ? { start: w.start, preflight: w.preflight, install: w.install, engine: w.engine, ...(w.grants ? { grants: w.grants } : {}) } : {}) }) as never;
}
