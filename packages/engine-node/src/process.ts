/**
 * Ending a process and everything it started (W18), for scripts and for git. The machine's way, or
 * a test's stand-in (ProcessControl), so every path is proven without killing anything real.
 */
import { spawn } from 'node:child_process';
import { asError } from './fail.js';

/** How long a stopped process has to end before it is killed (W18). */
export const KILL_GRACE_MS = 2_000;

/** How the workers end a process and what it started. The machine's own, or a test's stand-in. */
export interface ProcessControl {
  platform: NodeJS.Platform;
  /** Send a signal to the process group led by `pid` (POSIX). */
  signalGroup(pid: number, signal: NodeJS.Signals): void;
  /** Call `f` once after `ms`, without keeping the engine alive for it. */
  later(ms: number, f: () => void): void;
  /** End the process tree of `pid` (Windows); a failure goes to `onError`. */
  taskkill(pid: number, onError: (e: Error) => void): void;
}

export const machineControl: ProcessControl = {
  platform: process.platform,
  signalGroup: (pid, signal) => {
    process.kill(-pid, signal);
  },
  later: (ms, f) => {
    setTimeout(f, ms).unref();
  },
  taskkill: (pid, onError) => {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', onError);
  },
};

/** A process that is already gone is the one failure of a kill that is not a failure. */
const gone = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'ESRCH';

/**
 * End a process and what it started: on POSIX its group is asked (SIGTERM), then killed (SIGKILL)
 * after KILL_GRACE_MS; on Windows its tree is ended at once. A process that never started (no pid)
 * has nothing to end. Any failure but "already gone" goes to `onError`.
 */
export function killTree(pid: number | undefined, onError: (e: Error) => void, ctl: ProcessControl = machineControl): void {
  if (pid === undefined) return;
  if (ctl.platform === 'win32') {
    ctl.taskkill(pid, onError);
    return;
  }
  const signal = (s: NodeJS.Signals) => {
    try {
      ctl.signalGroup(pid, s);
    } catch (e) {
      if (!gone(e)) onError(asError(e));
    }
  };
  signal('SIGTERM');
  ctl.later(KILL_GRACE_MS, () => {
    signal('SIGKILL');
  });
}

