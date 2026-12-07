/**
 * The engine process's composition root (docs/engine-service-spec.md ES1, ES3): it reads the
 * machine (environment, clock, randomness, signals, the agent program) and hands it to
 * `startEngine`. Wiring only: every rule it relies on is proven where it lives.
 *
 * Exit codes: 78 (`EX_CONFIG`) when the runtime or the configuration is not valid, named by
 * variable; 70 (`EX_SOFTWARE`) when shutdown did not finish within `SHUTDOWN_MS`, or startup failed
 * after the configuration was read; 0 after an orderly shutdown.
 */
import { randomBytes } from 'node:crypto';
import { acpRunner, findProgram } from '@flowbench/agent-acp';
import { checkRuntime } from '@flowbench/contracts';
import { findPython } from '@flowbench/engine-node';
import { DEFAULT_HOST, DEFAULT_PORT, engineConfig } from './config.js';
import { ENGINE_VERSION } from './http.js';
import { machineOf } from './machine.js';
import { buildOf, checkSetup, dropFirst, readSecretFile } from '@flowbench/service-node';
import { startEngine, type Every } from './server.js';

const EX_CONFIG = 78;
const EX_SOFTWARE = 70;

/** One log line, JSON, on stderr (stdout carries only the `listening` line). */
function log(level: 'info' | 'error', what: string, error?: unknown): void {
  const line = { at: new Date().toISOString(), level, what, ...(error !== undefined ? { error: error instanceof Error ? error.message : JSON.stringify(error) } : {}) };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}

const every: Every = (ms, f) => {
  const t = setInterval(f, ms);
  t.unref();
  return () => {
    clearInterval(t);
  };
};

async function main(): Promise<void> {
  // root is given up before anything is opened: the data, the agents, the scripts (ADR-0040, ADR-0054)
  if (!dropFirst('engine')) return;
  // ADR-0055 item 5, QA P16-1: under a setup older or newer than this code the service still serves reads, and refuses new work
  const setup = await checkSetup({ service: 'engine', version: ENGINE_VERSION, env: process.env, prefix: 'FLOWBENCH_ENGINE_', host: DEFAULT_HOST, port: DEFAULT_PORT, log: (what) => { log('error', what); } });
  if (setup === 'refused') return;
  const runtime = checkRuntime(process.versions.node);
  if (!runtime.ok) {
    log('error', runtime.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const c = engineConfig(process.env, process.pid, randomBytes(4).toString('hex'), process.platform);
  if (!c.ok) {
    log('error', c.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const cfg = c.value;
  const posix = process.platform !== 'win32';
  let token: string;
  try {
    token = await readSecretFile(cfg.tokenFile, posix);
  } catch (e) {
    log('error', 'The service token file (FLOWBENCH_ENGINE_TOKEN_FILE) cannot be used', e);
    process.exitCode = EX_CONFIG;
    return;
  }
  // ADR-0046: what this machine runs, seeded from the environment; the runner reads it every turn
  // ADR-0057 condition 3: a sign-in's log line names the server's address and what happened, never a token
  const machine = machineOf(cfg, process.env, process.platform, (e) => {
    log('info', `Tool server sign-in ${e.kind}: ${e.url}${e.why !== undefined ? ` (${e.why})` : ''}`);
  });
  const make = (secretsOf: (call: string) => ReadonlyMap<string, string>) =>
    acpRunner({ setup: machine, servers: cfg.servers, secretsOf, env: process.env, toolCheck: (spec) => machine.checkTool(spec), signedIn: (spec) => machine.signedIn(spec), installed: async (a) => (await findProgram(a.command, process.env, process.platform)) !== undefined });
  const engine = await startEngine(cfg, {
    build: () => buildOf(process.env),
    pending: () => setup.pending,
    runner: (calls) => make((id) => calls.of(id)).run,
    runnerReady: () => make(() => new Map()).ready(),
    machine,
    token,
    tools: { platform: process.platform, bash: cfg.bash, python: cfg.python ?? findPython() },
    clock: { ms: () => Date.now(), iso: () => new Date().toISOString() },
    every,
    posix,
    report: (what, error) => {
      log('error', what, error);
    },
    info: (what) => {
      log('info', what);
    },
  });
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'info', what: 'listening', url: engine.url, instance: cfg.instance })}\n`);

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
    engine.close().then(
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
  log('error', 'The engine could not start', e);
  process.exitCode = EX_SOFTWARE;
});
