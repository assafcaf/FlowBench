/**
 * The push credential of a run (ADR-0048 amendment 5): git asks the engine's own credential helper,
 * and the engine answers with the secret the person granted in the Run dialog for that run's
 * origin, read from the machine when git asks. The value is never written: not in a file of the
 * clone or the checkout, not in the agent's environment, not in a prompt, not in the person's
 * repository. The helper is set on the engine's clone only (`syncClone`'s `helper`).
 *
 * How: the engine listens on a local socket (a named pipe on Windows) only it opens; the helper is
 * a small script the engine writes beside it, which passes git's question and the folder git asks
 * from to the socket and git the answer. A folder in a run's own folder (its checkout or a
 * worktree) gets that run's grant, for its origin's protocol and host only; any other question
 * gets no answer, so git goes on as it would with no helper, and fails in its own words.
 *
 * The engine is not a sandbox: an agent of the run can ask git for the credential as git can, and
 * the token reaches what it reaches. The Run dialog says so (ADR-0047 amendment 1, M9).
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { credentialHost } from './clone.js';

/** What the person granted for one run: where its pushes go and the machine secret that holds the credential. */
export interface PushGrant {
  origin: string;
  secret: string;
}

/** The longest unix socket path every platform takes (sun_path is 104 bytes on macOS). */
const SOCKET_MAX = 100;
/** The most a helper may send: git's question is a few short lines. */
const ASK_MAX = 64 * 1024;
/** How long the engine waits for a helper's question before it hangs up. */
const ASK_MS = 10_000;

/**
 * The helper git runs (`credential.helper`): it passes git's question and the folder it runs in to
 * the engine's socket, and the answer to git. It answers only `get`; it stores and erases nothing.
 * No engine to ask: no answer, and git goes on without one. The socket is written into the script,
 * never passed as an argument: a shell on Windows may rewrite an argument that looks like a path.
 */
export function helperScript(socket: string): string {
  return `// FlowBench's credential helper (ADR-0048 amendment 5): asks the engine; holds nothing.
import { connect } from 'node:net';
const socket = ${JSON.stringify(socket)};
const op = process.argv[2];
if (op !== 'get') process.exit(0);
let ask = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { ask += d; });
process.stdin.on('end', () => {
  // one line asks, and the engine closes when it has answered: a named pipe on Windows does not keep a half-closed connection open
  const c = connect(socket, () => { c.write(JSON.stringify({ cwd: process.cwd(), ask }) + '\\n'); });
  let out = '';
  let said = false;
  c.setEncoding('utf8');
  c.on('data', (d) => { out += d; });
  c.on('close', () => { if (!said) { said = true; process.stdout.write(out); } });
  c.on('error', (e) => { process.stderr.write('FlowBench could not be asked for a credential: ' + e.message + '\\n'); process.exit(0); });
});
`;
}

/** A word for the shell git runs a helper with: single-quoted, so nothing in it is read as the shell's. */
const quoted = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Where one engine listens: a named pipe on Windows, else a socket in its data folder (or the temp
 * folder, when that path is too long). `id` is this engine's own, so two engines on one data folder
 * never take each other's.
 */
export function pushSocketIn(dataDir: string, id: string, platform: NodeJS.Platform = process.platform): string {
  const tag = `${createHash('sha256').update(dataDir).digest('hex').slice(0, 12)}-${id}`;
  if (platform === 'win32') return `\\\\.\\pipe\\flowbench-push-${tag}`;
  const inData = join(dataDir, 'push', `${id}.sock`);
  return Buffer.byteLength(inData) <= SOCKET_MAX ? inData : join(tmpdir(), `flowbench-push-${tag}.sock`);
}

/** Git's question as its lines say it (`protocol=https`, `host=github.com`, …). */
function asked(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0) out.set(line.slice(0, at), line.slice(at + 1));
  }
  return out;
}

/** The username git is given with a token: the one the origin names, else one every host that takes a token as a password takes. */
function userOf(origin: string): string {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^@/?#:]+)@/.exec(origin);
  return m?.[1] ?? 'x-access-token';
}

export interface PushKeeper {
  /** The helper command for `credential.helper` (`syncClone`'s `helper`). */
  readonly helper: string;
  /** Answer questions from `folder` (a run's own folder: its checkout and worktrees) with `grant`. */
  grant(folder: string, grant: PushGrant): void;
  /** Stop answering for `folder` (a run deleted). */
  forget(folder: string): void;
  close(): Promise<void>;
}

/**
 * Listen for the helper's questions. `value(name)` reads a machine secret when git asks (undefined:
 * the machine has none now, and git gets no answer). `node` is the program that runs the helper.
 */
export async function pushKeeper(o: { dataDir: string; value: (secret: string) => string | undefined; node?: string; platform?: NodeJS.Platform; report?: (what: string, e: unknown) => void }): Promise<PushKeeper> {
  const platform = o.platform ?? process.platform;
  const id = randomBytes(6).toString('hex');
  const socket = pushSocketIn(o.dataDir, id, platform);
  // one script per data folder, so a clone's helper setting stays right across the engine's restarts; it names this engine's socket
  const script = join(o.dataDir, 'push', 'helper.mjs');
  mkdirSync(join(o.dataDir, 'push'), { recursive: true });
  writeFileSync(script, helperScript(socket));
  const grants = new Map<string, PushGrant>();
  const real = (p: string): string => {
    try {
      return realpathSync.native(p);
    } catch {
      return p;
    }
  };
  /** The grant of the run whose folder holds `cwd`. */
  const grantOf = (cwd: string): PushGrant | undefined => {
    const at = real(cwd);
    for (const [folder, g] of grants) {
      const rel = relative(folder, at);
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return g;
    }
    return undefined;
  };
  const answer = (text: string): string => {
    const q = JSON.parse(text) as { cwd?: unknown; ask?: unknown };
    if (typeof q.cwd !== 'string' || typeof q.ask !== 'string') return '';
    const g = grantOf(q.cwd);
    if (g === undefined) return '';
    const want = credentialHost(g.origin);
    const a = asked(q.ask);
    const host = `${(a.get('protocol') ?? '').toLowerCase()}://${(a.get('host') ?? '').toLowerCase()}`;
    // only for the origin's protocol and host: a push anywhere else gets no answer
    if (want === undefined || host !== want) return '';
    const value = o.value(g.secret);
    if (value === undefined || /[\r\n\0]/.test(value)) return '';
    const user = a.get('username') ?? userOf(g.origin);
    return `username=${user}\npassword=${value}\n`;
  };
  const serve = (c: Socket): void => {
    let text = '';
    c.setEncoding('utf8');
    c.setTimeout(ASK_MS, () => c.destroy());
    let done = false;
    // the question is one line: the answer goes as soon as it is whole, never waiting for the helper to half-close
    const reply = (): void => {
      if (done) return;
      done = true;
      let out = '';
      try {
        out = answer(text.split('\n')[0] ?? '');
      } catch (e) {
        o.report?.('a credential question', e);
      }
      c.end(out);
    };
    c.on('data', (d: string) => {
      text += d;
      if (text.length > ASK_MAX) c.destroy();
      else if (text.includes('\n')) reply();
    });
    c.on('end', reply);
    c.on('error', () => undefined);
  };
  if (platform !== 'win32' && existsSync(socket)) rmSync(socket);
  const server: Server = createServer(serve);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, () => {
      server.off('error', reject);
      resolve();
    });
  });
  // only the engine's own user may ask
  if (platform !== 'win32') chmodSync(socket, 0o600);
  const node = (o.node ?? process.execPath).replace(/\\/g, '/');
  return {
    helper: `!${quoted(node)} ${quoted(script.replace(/\\/g, '/'))}`,
    grant(folder, g) {
      grants.set(real(folder), g);
    },
    forget(folder) {
      grants.delete(real(folder));
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        if (platform !== 'win32') rmSync(socket, { force: true });
      }),
  };
}
