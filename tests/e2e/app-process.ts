/** `npm run app` as its own process, for the e2e tests that run the whole app (engine, Gateway, web door). */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './helpers.js';

export interface AppProcess {
  /** The web app's address, without a trailing slash. */
  web: string;
  /** Stops it as a person does (SIGTERM), and waits for it to exit. */
  stop: () => Promise<void>;
  /** Kills it at once (SIGKILL): a crash, a power cut. Nothing in it gets to clean up. */
  crash: () => Promise<void>;
}

/** Starts the app; resolves once it says it is running. */
export function app(env: Record<string, string>): Promise<AppProcess> {
  const child = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'packages/stack/src/main.ts')], { cwd: ROOT, env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...(process.env['SystemRoot'] !== undefined ? { SystemRoot: process.env['SystemRoot'] } : {}), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = new Promise<void>((r) => child.on('exit', () => r()));
  const end = async (signal: NodeJS.Signals): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    await ended;
  };
  let out = '';
  let err = '';
  child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
      const m = /FlowBench is running at (\S+) /.exec(out);
      if (m?.[1] !== undefined) resolve({ web: m[1].replace(/\/$/, ''), stop: () => end('SIGTERM'), crash: () => end('SIGKILL') });
    });
    child.on('exit', (code) => {
      reject(new Error(`the app ended (exit ${String(code)}) before it was running:\n${out}\n${err}`));
    });
  });
}
