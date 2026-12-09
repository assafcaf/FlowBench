/**
 * Fleet's composition root: it reads the machine (environment, the two token files, signals) and
 * hands it to `startFleet`. Wiring only: every rule it relies on is proven where it lives.
 *
 * Exit codes: 78 (`EX_CONFIG`) when the runtime, the configuration or a token file is not valid,
 * named by variable; 70 (`EX_SOFTWARE`) when shutdown did not finish within `SHUTDOWN_MS`, or
 * startup failed after the configuration was read; 0 after an orderly shutdown.
 */
import { checkRuntime } from '@flowbench/contracts';
import { buildOf, checkSetup, dropFirst, readSecretFile } from '@flowbench/service-node';
import { tokens } from './auth.js';
import { DEFAULT_HOST, DEFAULT_PORT, fleetConfig } from './config.js';
import { FLEET_VERSION } from './http.js';
import { startFleet } from './server.js';

const EX_CONFIG = 78;
const EX_SOFTWARE = 70;

/** One log line, JSON, on stderr (stdout carries only the `listening` line). */
function log(level: 'info' | 'error', what: string, error?: unknown): void {
  const line = { at: new Date().toISOString(), level, what, ...(error !== undefined ? { error: error instanceof Error ? error.message : JSON.stringify(error) } : {}) };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}

/** A token file's text, or undefined after logging which variable names an unusable file. */
async function token(variable: string, path: string, posix: boolean): Promise<string | undefined> {
  try {
    return await readSecretFile(path, posix);
  } catch (e) {
    log('error', `The service token file (${variable}) cannot be used`, e);
    return undefined;
  }
}

async function main(): Promise<void> {
  if (!dropFirst('fleet')) return;
  // ADR-0055 item 5: a setup this code cannot read at all is refused before the configuration is read;
  // one an update waits for is logged, and Fleet still serves (it starts no run work of its own)
  if ((await checkSetup({ service: 'fleet', version: FLEET_VERSION, env: process.env, prefix: 'FLOWBENCH_FLEET_', host: DEFAULT_HOST, port: DEFAULT_PORT, log: (what) => { log('error', what); } })) === 'refused') return;
  const runtime = checkRuntime(process.versions.node);
  if (!runtime.ok) {
    log('error', runtime.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const c = fleetConfig(process.env, process.pid);
  if (!c.ok) {
    log('error', c.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const cfg = c.value;
  const posix = process.platform !== 'win32';
  const gateway = await token('FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE', cfg.gatewayTokenFile, posix);
  const engine = await token('FLOWBENCH_FLEET_ENGINE_TOKEN_FILE', cfg.engineTokenFile, posix);
  if (gateway === undefined || engine === undefined) {
    process.exitCode = EX_CONFIG;
    return;
  }
  // FL2: one token never speaks for both clients
  const t = tokens(gateway, engine);
  if (!t.ok) {
    log('error', t.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const fleet = await startFleet(cfg, {
    tokens: t.value,
    build: buildOf(process.env),
    report: (what, error) => {
      log('error', what, error);
    },
  });
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'info', what: 'listening', url: fleet.url, instance: cfg.instance })}\n`);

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
    fleet.close().then(
      () => {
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
  log('error', 'Fleet could not start', e);
  process.exitCode = EX_SOFTWARE;
});
