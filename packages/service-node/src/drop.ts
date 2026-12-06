/**
 * Every FlowBench service started as root gives root up itself, first thing, before it opens
 * anything (ADR-0040, ADR-0054 item 1). The container's entrypoint works out who to become (the
 * owner of the repositories folder, or the image's default user) and starts the service, still as
 * root, with `FLOWBENCH_RUN_AS` (`uid:gid`, or a user name) and why in `FLOWBENCH_RUN_AS_WHY`.
 *
 * The drop is in the service's own process on purpose: a process that changes user itself is
 * marked not dumpable by the kernel, so its `/proc/<pid>/environ` (tool server tokens, service
 * configuration) stays root's and the agents and scripts it starts, running as that user, cannot
 * read it. A wrapper that drops and then `exec`s the service (gosu, setpriv) would make the
 * service dumpable again.
 */
import { userInfo } from 'node:os';

/** Who a service becomes: numbers (what the entrypoint passes) or a user name. */
export type RunAs = { uid: number; gid: number } | { name: string };

/** `FLOWBENCH_RUN_AS`: `uid:gid` (each 1 to 2^31-1; never root) or a user name such as `node`. */
export function parseRunAs(text: string | undefined): { ok: true; value: RunAs | undefined } | { ok: false; error: string } {
  const t = text?.trim() ?? '';
  if (t === '') return { ok: true, value: undefined };
  const n = /^(\d{1,10}):(\d{1,10})$/.exec(t);
  if (n) {
    const uid = Number(n[1]);
    const gid = Number(n[2]);
    if (uid === 0) return { ok: false, error: 'FLOWBENCH_RUN_AS names root (uid 0). Name the user the service runs as instead.' };
    if (uid > 2147483647 || gid > 2147483647) return { ok: false, error: `FLOWBENCH_RUN_AS ${t} is out of range.` };
    return { ok: true, value: { uid, gid } };
  }
  if (/^[a-z_][a-z0-9_-]{0,31}$/.test(t)) return t === 'root' ? { ok: false, error: 'FLOWBENCH_RUN_AS names root. Name the user the service runs as instead.' } : { ok: true, value: { name: t } };
  return { ok: false, error: `FLOWBENCH_RUN_AS is "${t}": give uid:gid (such as 1000:1000) or a user name (such as node).` };
}

/** The few process calls a drop makes, so it can be tested without root. */
export interface Identity {
  platform: NodeJS.Platform;
  getuid: () => number;
  /** The name of the user this process runs as. */
  username: () => string;
  setgroups: (groups: number[]) => void;
  initgroups: (user: string, group: string) => void;
  setgid: (group: number | string) => void;
  setuid: (user: number | string) => void;
}

export type Dropped = { ok: true; did: 'dropped' | 'already' | 'none'; note?: string } | { ok: false; error: string };

const word = (r: RunAs): string => ('name' in r ? r.name : `${String(r.uid)}:${String(r.gid)}`);

/** Becomes `runAs` (groups, then group, then user, in that order) when started as root. `service` names it in the messages. */
export function dropTo(service: string, runAs: RunAs | undefined, id: Identity): Dropped {
  const The = `The ${service}`;
  if (runAs === undefined) {
    if (id.platform !== 'win32' && id.getuid() === 0) return { ok: true, did: 'none', note: `${The} runs as root, and so does everything it starts. Name the user it runs as in FLOWBENCH_RUN_AS.` };
    return { ok: true, did: 'none' };
  }
  const who = word(runAs);
  if (id.platform === 'win32') return { ok: false, error: `FLOWBENCH_RUN_AS works only where a process can change user (Linux, macOS). Leave it unset on Windows.` };
  if (id.getuid() !== 0) {
    const same = 'name' in runAs ? id.username() === runAs.name : id.getuid() === runAs.uid;
    if (same) return { ok: true, did: 'already', note: `${The} started as ${who}, not as root: its environment (tokens) is readable by what it starts. Start it as root with FLOWBENCH_RUN_AS=${who} to keep it from them.` };
    return { ok: false, error: `${The} runs as ${id.username()}, so it cannot become ${who} (FLOWBENCH_RUN_AS). Start it as root, or as ${who}.` };
  }
  try {
    if ('name' in runAs) {
      id.initgroups(runAs.name, runAs.name);
      id.setgid(runAs.name);
      id.setuid(runAs.name);
    } else {
      id.setgroups([runAs.gid]);
      id.setgid(runAs.gid);
      id.setuid(runAs.uid);
    }
  } catch (e) {
    return { ok: false, error: `${The} could not become ${who} (FLOWBENCH_RUN_AS): ${e instanceof Error ? e.message : String(e)}` };
  }
  if (id.getuid() === 0) return { ok: false, error: `${The} is still root after becoming ${who} (FLOWBENCH_RUN_AS).` };
  return { ok: true, did: 'dropped' };
}

/** The process calls a drop uses (Node's own; absent on Windows). */
type ProcessCalls = Pick<NodeJS.Process, 'platform' | 'getuid' | 'setgroups' | 'initgroups' | 'setgid' | 'setuid'>;

/** This process's identity calls (`p`: the process, given in tests). */
export const processIdentity = (p: ProcessCalls = process): Identity => ({
  platform: p.platform,
  getuid: () => p.getuid?.() ?? -1,
  username: () => userInfo().username,
  setgroups: (g) => p.setgroups?.(g),
  initgroups: (u, g) => p.initgroups?.(u, g),
  setgid: (g) => p.setgid?.(g),
  setuid: (u) => p.setuid?.(u),
});

/**
 * The drop every service's main makes first: reads `FLOWBENCH_RUN_AS` and `FLOWBENCH_RUN_AS_WHY`
 * from `env`, becomes that user, and says who it runs as and why (the start log). `ok: false`
 * means the service must stop (exit 78, a configuration error).
 */
export function dropFromEnv(service: string, env: NodeJS.ProcessEnv, id: Identity = processIdentity()): { ok: true; lines: string[] } | { ok: false; error: string } {
  const r = parseRunAs(env['FLOWBENCH_RUN_AS']);
  if (!r.ok) return r;
  const d = dropTo(service, r.value, id);
  if (!d.ok) return d;
  const lines: string[] = [];
  if (d.did === 'dropped' && r.value !== undefined) {
    const why = env['FLOWBENCH_RUN_AS_WHY']?.trim();
    lines.push(`Runs as ${word(r.value)}${why ? `: ${why}` : ''}.`);
  }
  if (d.note !== undefined) lines.push(d.note);
  return { ok: true, lines };
}

/** `dropFromEnv` for a service's main, first thing: logs (JSON lines on stderr) who it runs as and
 *  why; false, with exit code 78 set, when it cannot become that user and must not go on. */
export function dropFirst(service: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const r = dropFromEnv(service, env);
  const at = new Date().toISOString();
  if (!r.ok) {
    process.stderr.write(`${JSON.stringify({ at, level: 'error', what: r.error })}\n`);
    process.exitCode = 78;
    return false;
  }
  for (const what of r.lines) process.stderr.write(`${JSON.stringify({ at, level: 'info', what })}\n`);
  return true;
}
