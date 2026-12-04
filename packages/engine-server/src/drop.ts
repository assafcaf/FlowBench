/**
 * The engine started as root gives root up before it opens anything (ADR-0040): it becomes
 * `FLOWBENCH_ENGINE_USER`, the user its agents and scripts run as. Changing user makes the kernel
 * mark the process not dumpable, so its `/proc/<pid>/environ` (which holds the tool servers'
 * tokens and the engine's configuration) belongs to root and the agents, running as that user,
 * cannot read it. Started as that user already, nothing changes, and the start log says the
 * environment stays readable by the engine's own agents; started as root without one, the log says
 * its agents run as root too.
 */
export interface Identity {
  platform: NodeJS.Platform;
  getuid: () => number;
  /** The user's name this process runs as. */
  username: () => string;
  initgroups: (user: string, group: string) => void;
  setgid: (group: string) => void;
  setuid: (user: string) => void;
}

export type Dropped = { ok: true; did: 'dropped' | 'already' | 'none'; note?: string } | { ok: false; error: string };

export function dropTo(user: string | undefined, id: Identity): Dropped {
  if (user === undefined) {
    if (id.platform !== 'win32' && id.getuid() === 0) return { ok: true, did: 'none', note: 'The engine runs as root, so its agents and scripts do too. Name the user they run as in FLOWBENCH_ENGINE_USER.' };
    return { ok: true, did: 'none' };
  }
  if (id.platform === 'win32') return { ok: false, error: 'FLOWBENCH_ENGINE_USER works only where the engine can change user (Linux, macOS). Leave it unset on Windows.' };
  if (id.getuid() !== 0) {
    if (id.username() === user) return { ok: true, did: 'already', note: `Started as ${user}, not as root: the engine's environment (tool server tokens) is readable by its agents. Start it as root with FLOWBENCH_ENGINE_USER=${user} to keep it from them.` };
    return { ok: false, error: `The engine runs as ${id.username()}, so it cannot become ${user} (FLOWBENCH_ENGINE_USER). Start it as root, or as ${user}.` };
  }
  try {
    id.initgroups(user, user);
    id.setgid(user);
    id.setuid(user);
  } catch (e) {
    return { ok: false, error: `The engine could not become ${user} (FLOWBENCH_ENGINE_USER): ${e instanceof Error ? e.message : String(e)}` };
  }
  if (id.getuid() === 0) return { ok: false, error: `The engine is still root after becoming ${user} (FLOWBENCH_ENGINE_USER).` };
  return { ok: true, did: 'dropped' };
}
