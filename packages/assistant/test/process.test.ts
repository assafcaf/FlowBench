/**
 * The Assistant as a real process (AS1): started the way it is deployed, with a real ACP agent
 * process; a conversation's turn goes from the person's message to its end over HTTP; SIGTERM shuts
 * it down in order. Bad configuration ends it with 78, naming the variable and never its value.
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ASSISTANT_CONTRACT, AssistantEvent, Conversation, IDEMPOTENCY_HEADER, PERSON_HEADER } from '@flowbench/contracts';
import { afterEach, describe, expect, it } from 'vitest';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const AGENT = fileURLToPath(new URL('./fixtures/agent.mjs', import.meta.url));
const TOKEN = 'assistant-service-token-0123456789';

const made: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-assistant-proc-'));
  made.push(d);
  return d;
}
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Proc {
  child: ChildProcessByStdio<null, Readable, Readable>;
  out: string;
  err: string;
  /** Resolves with the exit code (null when ended by a signal). */
  ended: Promise<number | null>;
  /** Resolves when stdout holds `text`. */
  says: (text: string) => Promise<void>;
}

function start(env: Record<string, string>): Proc {
  const child = spawn(process.execPath, ['--import', 'tsx', MAIN], { env: { PATH: process.env['PATH'] ?? '', ...(process.env['SystemRoot'] !== undefined ? { SystemRoot: process.env['SystemRoot'] } : {}), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const p: Proc = {
    child,
    out: '',
    err: '',
    ended: new Promise((r) => {
      child.on('exit', (code) => {
        r(code);
      });
    }),
    says: (text) =>
      new Promise((resolve, reject) => {
        const look = (): void => {
          if (p.out.includes(text)) resolve();
        };
        child.stdout.on('data', look);
        child.on('exit', () => {
          reject(new Error(`the Assistant ended before saying "${text}": ${p.err}`));
        });
        look();
      }),
  };
  child.stdout.on('data', (d: Buffer) => (p.out += d.toString('utf8')));
  child.stderr.on('data', (d: Buffer) => (p.err += d.toString('utf8')));
  return p;
}

/** The stored events of an SSE stream's text, in order. */
function eventsOf(text: string): AssistantEvent[] {
  const out: AssistantEvent[] = [];
  for (const frame of text.split('\n\n')) {
    const lines = frame.split('\n');
    if (!lines.includes('event: assistant')) continue;
    const data = lines.find((l) => l.startsWith('data: '));
    if (data !== undefined) out.push(AssistantEvent.parse(JSON.parse(data.slice(6))));
  }
  return out;
}

describe('the Assistant process', () => {
  it('refuses a bad configuration with exit code 78, naming the variable and never its value', async () => {
    const data = tmp();
    const secret = 'sk-live-do-not-print-me';
    const p = start({
      FLOWBENCH_ASSISTANT_DATA_DIR: data,
      FLOWBENCH_ASSISTANT_TOKEN_FILE: join(data, 'token'),
      FLOWBENCH_ASSISTANT_AGENT: `{"command": "${secret}"`,
      FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: { description: 'Edits.' } }),
    });
    expect(await p.ended).toBe(78);
    expect(p.err).toContain('FLOWBENCH_ASSISTANT_AGENT');
    expect(p.err).not.toContain(secret);
    expect(p.out).toBe('');

    const noToken = start({
      FLOWBENCH_ASSISTANT_DATA_DIR: data,
      FLOWBENCH_ASSISTANT_TOKEN_FILE: join(data, 'none'),
      FLOWBENCH_ASSISTANT_AGENT: JSON.stringify({ command: process.execPath }),
      FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: { description: 'Edits.' } }),
    });
    expect(await noToken.ended).toBe(78);
    expect(noToken.err).toContain('FLOWBENCH_ASSISTANT_TOKEN_FILE');
  });

  it('runs a turn to its end with a real agent process, then shuts down in order on SIGTERM', async () => {
    const data = tmp();
    const tokenFile = join(data, 'token');
    writeFileSync(tokenFile, `${TOKEN}\n`);
    chmodSync(tokenFile, 0o600);
    const instructions = join(data, 'editor.md');
    writeFileSync(instructions, 'You help edit workflows.');
    const p = start({
      FLOWBENCH_ASSISTANT_DATA_DIR: data,
      FLOWBENCH_ASSISTANT_PORT: '0',
      FLOWBENCH_ASSISTANT_TOKEN_FILE: tokenFile,
      FLOWBENCH_ASSISTANT_AGENT: JSON.stringify({ command: process.execPath, args: [AGENT] }),
      FLOWBENCH_ASSISTANT_PROFILES: JSON.stringify({ editor: { description: 'Helps edit a workflow.', instructions } }),
    });
    try {
      await p.says('"listening"');
      const url = (JSON.parse(p.out.split('\n')[0] ?? '{}') as { url: string }).url;
      expect((await fetch(`${url}/livez`)).status).toBe(200);
      const ready = await fetch(`${url}/readyz`);
      expect(ready.status).toBe(200);
      const headers = { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ASSISTANT_CONTRACT, [PERSON_HEADER]: 'assaf', 'content-type': 'application/json' };
      expect((await fetch(`${url}/v1/conversations`, { method: 'POST', headers: { ...headers, authorization: 'Bearer wrong', [IDEMPOTENCY_HEADER]: 'k0' }, body: JSON.stringify({ profile: 'editor' }) })).status).toBe(401);

      const created = await fetch(`${url}/v1/conversations`, { method: 'POST', headers: { ...headers, [IDEMPOTENCY_HEADER]: 'k1' }, body: JSON.stringify({ profile: 'editor', title: 'A test' }) });
      expect(created.status).toBe(200);
      const conversation = Conversation.parse(await created.json());
      const sent = await fetch(`${url}/v1/conversations/${conversation.id}/turns`, { method: 'POST', headers: { ...headers, [IDEMPOTENCY_HEADER]: 'k2' }, body: JSON.stringify({ text: 'Add a review step.' }) });
      expect(sent.status).toBe(200);

      // follow the stream until the turn ends (R8: on the Assistant's own words, never a timer)
      const s = await fetch(`${url}/v1/conversations/${conversation.id}/stream`, { headers });
      expect(s.status).toBe(200);
      const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = s.body?.getReader();
      if (reader === undefined) throw new Error('no stream');
      let text = '';
      while (!text.includes('"type":"turn.ended"')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value);
      }
      await reader.cancel();
      const events = eventsOf(text);
      expect(events.map((e) => e.type)).toEqual(['turn.started', 'session', 'text', 'turn.ended']);
      expect(events.find((e) => e.type === 'session')).toMatchObject({ session: 'p1', resumed: false });
      const said = events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
      expect(said).toBe('Fixture heard: You help edit workflows. | Add a review step.');
      expect(events.at(-1)).toMatchObject({ type: 'turn.ended', outcome: 'done', stopReason: 'end_turn', tokens: { input: 7, output: 3 } });
    } finally {
      p.child.kill('SIGTERM');
    }
    const code = await p.ended;
    // Windows has no SIGTERM: the process is ended at once, without its handler
    if (process.platform !== 'win32') {
      expect(code).toBe(0);
      expect(p.err).toContain('"what":"stopped"');
    }
  });
});
