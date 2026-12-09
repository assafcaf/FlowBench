/**
 * The Gateway's process (ADR-0032, the `gateway` container image): the Gateway with the Compiler,
 * the Registry and the Library as modules inside it (ADR-0004), each on its own data folder
 * (ADR-0008). The engine and the Assistant are other processes, named by URL and service token
 * file in the Gateway's own configuration. With `FLOWBENCH_WEB_TOKEN_FILE` set, it also issues one
 * access token for `FLOWBENCH_PERSON` (default `me`) into that file (0600), for the web door, as
 * `startApp` does (APP2).
 *
 * Exit codes as the engine's (ES1): 78 (`EX_CONFIG`) when the runtime, the configuration or a
 * token file is not valid; 70 (`EX_SOFTWARE`) when startup failed after that, or shutdown did not
 * finish in time; 0 after an orderly shutdown. Wiring only: proven by starting the real process
 * (the compose smoke test, tests/docker).
 */
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { checkRuntime } from '@flowbench/contracts';
import { DEFAULT_HOST, DEFAULT_PORT, GATEWAY_VERSION, gatewayConfig, issueToken, startGateway } from '@flowbench/gateway';
import { buildOf, checkSetup, dropFirst, readSecretFile } from '@flowbench/service-node';
import { openFront, recordBuilds, restoreNames, upgradeDrafts } from './front.js';
import { secret } from './keys.js';

const EX_CONFIG = 78;
const EX_SOFTWARE = 70;

/** One log line, JSON, on stderr (stdout carries only the `listening` line). */
function log(level: 'info' | 'error', what: string, error?: unknown): void {
  const line = { at: new Date().toISOString(), level, what, ...(error !== undefined ? { error: error instanceof Error ? error.message : JSON.stringify(error) } : {}) };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}

const every = (ms: number, f: () => void): (() => void) => {
  const t = setInterval(f, ms);
  t.unref();
  return () => {
    clearInterval(t);
  };
};

async function main(): Promise<void> {
  // started as root in a container: become the user first, before anything is opened (ADR-0054)
  if (!dropFirst('Gateway')) return;
  // ADR-0055 item 5, QA P16-1: under a setup older or newer than this code the service still serves reads, and refuses new work
  const setup = await checkSetup({ service: 'gateway', version: GATEWAY_VERSION, env: process.env, prefix: 'FLOWBENCH_GATEWAY_', host: DEFAULT_HOST, port: DEFAULT_PORT, log: (what) => { log('error', what); } });
  if (setup === 'refused') return;
  const runtime = checkRuntime(process.versions.node);
  if (!runtime.ok) {
    log('error', runtime.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const c = gatewayConfig(process.env);
  if (!c.ok) {
    log('error', c.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const cfg = c.value;
  const webTokenFile = process.env['FLOWBENCH_WEB_TOKEN_FILE'];
  if (webTokenFile !== undefined && !isAbsolute(webTokenFile)) {
    log('error', 'The configuration is not valid: FLOWBENCH_WEB_TOKEN_FILE: must be an absolute path');
    process.exitCode = EX_CONFIG;
    return;
  }
  const posix = process.platform !== 'win32';
  let engineToken: string;
  let assistantToken: string | undefined;
  let launcherKey: string | undefined;
  try {
    engineToken = await readSecretFile(cfg.engineTokenFile, posix);
    if (cfg.assistant) assistantToken = await readSecretFile(cfg.assistant.tokenFile, posix);
    if (cfg.launcher) launcherKey = await readSecretFile(cfg.launcher.keyFile, posix);
  } catch (e) {
    log('error', 'A service secret file (FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE, FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE or FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE) cannot be used', e);
    process.exitCode = EX_CONFIG;
    return;
  }
  const now = (): string => new Date().toISOString();
  let front;
  try {
    front = openFront(process.env, { report: (what, e) => { log('error', what, e); }, now });
  } catch (e) {
    log('error', 'The Compiler, the Registry or the Library could not start', e);
    process.exitCode = EX_CONFIG;
    return;
  }
  await restoreNames(front, (line) => { log('info', line); }, (what, e) => { log('error', what, e); });
  await upgradeDrafts(front, (line) => { log('info', line); }, (what, e) => { log('error', what, e); });
  await recordBuilds(front, (line) => { log('info', line); }, (what, e) => { log('error', what, e); });
  const gateway = await startGateway(cfg, {
    build: () => buildOf(process.env),
    pending: () => setup.pending,
    engineToken,
    ...(assistantToken !== undefined ? { assistantToken } : {}),
    ...(launcherKey !== undefined ? { launcherKey } : {}),
    registry: front.registry.registry,
    library: front.library.library,
    compiler: front.compiler,
    now: () => Date.now(),
    secret,
    uuid: randomUUID,
    every,
    report: (what, e) => { log('error', what, e); },
  }).catch((e: unknown) => {
    front.close();
    throw e;
  });
  if (webTokenFile !== undefined) {
    const person = process.env['FLOWBENCH_PERSON'] ?? 'me';
    const issued = issueToken(gateway.store, person, secret, Date.now());
    if (!issued.ok) {
      log('error', `FLOWBENCH_PERSON: ${issued.error.message}`);
      await gateway.close();
      front.close();
      process.exitCode = EX_CONFIG;
      return;
    }
    await writeFile(webTokenFile, `${issued.value}\n`, { mode: 0o600 });
  }
  process.stdout.write(`${JSON.stringify({ at: now(), level: 'info', what: 'listening', url: gateway.url })}\n`);

  let stopping = false;
  const stop = (signal: NodeJS.Signals): void => {
    if (stopping) return;
    stopping = true;
    log('info', `${signal}: shutting down`);
    const late = setTimeout(() => {
      log('error', `Shutdown did not finish within ${String(cfg.shutdownMs)} ms`);
      process.exit(EX_SOFTWARE);
    }, cfg.shutdownMs);
    late.unref();
    gateway.close().then(
      () => {
        front.close();
        clearTimeout(late);
        log('info', 'stopped');
      },
      (e: unknown) => {
        log('error', 'Shutdown failed', e);
        process.exit(EX_SOFTWARE);
      },
    );
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e: unknown) => {
  log('error', 'The Gateway could not start', e);
  process.exitCode = EX_SOFTWARE;
});
