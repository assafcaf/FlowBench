/**
 * The Assistant process's composition root (docs/assistant-spec.md AS1): it reads the machine
 * (environment, clock, randomness, timers, signals, the agent program) and hands it to
 * `startAssistant`. Wiring only: every rule it relies on is proven where it lives.
 *
 * Exit codes: 78 (`EX_CONFIG`) when the runtime or the configuration is not valid, named by
 * variable; 70 (`EX_SOFTWARE`) when shutdown did not finish within its deadline, or startup failed
 * after the configuration was read; 0 after an orderly shutdown.
 */
import { randomUUID } from 'node:crypto';
import { findProgram } from '@flowbench/agent-acp';
import { checkRuntime } from '@flowbench/contracts';
import { buildOf, checkSetup, dropFirst, readSecretFile } from '@flowbench/service-node';
import { acpCheck, acpTurns } from './acp.js';
import { DEFAULT_HOST, DEFAULT_PORT, assistantConfig } from './config.js';
import { ASSISTANT_VERSION } from './http.js';
import { checkFolder, startAssistant } from './server.js';

const EX_CONFIG = 78;
const EX_SOFTWARE = 70;

function log(level: 'info' | 'error', what: string, error?: unknown): void {
  const line = { at: new Date().toISOString(), level, what, ...(error !== undefined ? { error: error instanceof Error ? error.message : JSON.stringify(error) } : {}) };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}

async function main(): Promise<void> {
  // started as root in a container: become the user first, before anything is opened (ADR-0054)
  if (!dropFirst('Assistant')) return;
  // ADR-0055 item 5, QA P16-1: under a setup older or newer than this code the service still serves reads, and refuses new work
  const setup = await checkSetup({ service: 'assistant', version: ASSISTANT_VERSION, env: process.env, prefix: 'FLOWBENCH_ASSISTANT_', host: DEFAULT_HOST, port: DEFAULT_PORT, log: (what) => { log('error', what); } });
  if (setup === 'refused') return;
  const runtime = checkRuntime(process.versions.node);
  if (!runtime.ok) {
    log('error', runtime.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const c = assistantConfig(process.env);
  if (!c.ok) {
    log('error', c.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const cfg = c.value;
  let token: string;
  try {
    token = await readSecretFile(cfg.tokenFile, process.platform !== 'win32');
  } catch (e) {
    log('error', 'The service token file (FLOWBENCH_ASSISTANT_TOKEN_FILE) cannot be used', e);
    process.exitCode = EX_CONFIG;
    return;
  }
  const assistant = await startAssistant(cfg, {
    build: () => buildOf(process.env),
    pending: () => setup.pending,
    token,
    runner: acpTurns({ agent: cfg.agent, env: process.env }),
    check: acpCheck({ agent: cfg.agent, env: process.env, cwd: checkFolder(cfg.dataDir) }),
    runnerReady: async () =>
      (await findProgram(cfg.agent.command, process.env, process.platform)) !== undefined
        ? { name: 'runner', ok: true }
        : { name: 'runner', ok: false, reason: `The agent program "${cfg.agent.command}" is not installed on this machine. Install it, or name another in FLOWBENCH_ASSISTANT_AGENT.` },
    now: () => Date.now(),
    id: () => randomUUID(),
    after: (ms, f) => {
      const t = setTimeout(f, ms);
      t.unref();
      return () => {
        clearTimeout(t);
      };
    },
    report: (what, error) => {
      log('error', what, error);
    },
  });
  if (assistant.recovered > 0) log('info', `ended ${String(assistant.recovered)} turn(s) a stopped process left running`);
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'info', what: 'listening', url: assistant.url })}\n`);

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
    assistant.close().then(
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
  log('error', 'The Assistant could not start', e);
  process.exitCode = EX_SOFTWARE;
});
