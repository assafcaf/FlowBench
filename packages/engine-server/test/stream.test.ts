import { EventEmitter } from 'node:events';
import { request, type ClientRequest, type ServerResponse } from 'node:http';
import { ENGINE_API_LIMITS, type EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { StreamHub } from '../src/index.js';
import { TOKEN, command, engine, reported, settled, startBody } from './support.js';

const ev = (seq: number): EngineEvent => ({ type: 'Stopped', seq, at: '2026-12-02T00:00:00.000Z' });

/** A response that keeps what is written, and can be closed by the "client". */
class FakeRes extends EventEmitter {
  written: string[] = [];
  writableLength = 0;
  destroyed = false;
  ended = false;
  writeHead(): this {
    return this;
  }
  write(s: string): boolean {
    this.written.push(s);
    return true;
  }
  end(): void {
    this.ended = true;
  }
  destroy(): void {
    this.destroyed = true;
  }
  ids(): number[] {
    return this.written.flatMap((w) => {
      const m = /^id: (\d+)/.exec(w);
      return m?.[1] === undefined ? [] : [Number(m[1])];
    });
  }
}
const asRes = (r: FakeRes): ServerResponse => r as unknown as ServerResponse;

describe('the run event stream (ES10)', () => {
  it('sends every stored line after the client\'s last, then what arrives during and after the replay, once each, in order', async () => {
    const stored = [1, 2, 3].map(ev);
    const pages: number[] = [];
    const hub: StreamHub = new StreamHub(
      (_run, after) => {
        pages.push(after);
        // an append lands while the replay is under way
        hub.publish('r1', [ev(3), ev(4)]);
        return Promise.resolve(stored.filter((e) => e.seq > after));
      },
      (what, e) => reported.push({ what, error: e }),
    );
    const res = new FakeRes();
    await hub.follow('r1', 1, asRes(res));
    hub.publish('r1', [ev(5)]);
    expect(res.ids()).toEqual([2, 3, 4, 5]);
    expect(pages).toEqual([1]);
    expect(hub.count('r1')).toBe(1);
    res.emit('close');
    expect(hub.count('r1')).toBe(0);
    hub.publish('r1', [ev(6)]);
    hub.close();
  });

  it('pages through a long log, and cuts off a client that falls too far behind', async () => {
    const all = Array.from({ length: ENGINE_API_LIMITS.page + 5 }, (_, i) => ev(i + 1));
    const hub = new StreamHub((_r, after, limit) => Promise.resolve(all.filter((e) => e.seq > after).slice(0, limit)), (what, e) => reported.push({ what, error: e }));
    const res = new FakeRes();
    await hub.follow('r1', 0, asRes(res));
    expect(res.ids().length).toBe(all.length);
    res.writableLength = ENGINE_API_LIMITS.streamBacklog * 4096 + 1;
    hub.publish('r1', [ev(all.length + 1)]);
    expect(res.ended).toBe(true);
    expect(hub.count('r1')).toBe(0);
    hub.close();
  });

  it('cuts off a client whose replay lets too much pile up', async () => {
    const hub: StreamHub = new StreamHub(
      () => {
        hub.publish('r1', Array.from({ length: ENGINE_API_LIMITS.streamBacklog + 1 }, (_, i) => ev(i + 1)));
        return Promise.resolve([]);
      },
      (what, e) => reported.push({ what, error: e }),
    );
    const res = new FakeRes();
    await hub.follow('r1', 0, asRes(res));
    expect(res.ended).toBe(true);
    hub.close();
  });

  it('ends a stream whose stored lines it cannot read or prove, and says so', async () => {
    const hub = new StreamHub(() => Promise.resolve([{ seq: 1, nope: true }]), (what, e) => reported.push({ what, error: e }));
    const res = new FakeRes();
    await hub.follow('r1', 0, asRes(res));
    expect(res.destroyed).toBe(true);
    expect(reported.splice(0).map((r) => r.what)).toEqual(['Could not replay run r1 to a stream']);
    hub.close();
  });

  it('keeps idle streams open with a comment line', async () => {
    let beat: () => void = () => undefined;
    const ticked = new Promise<void>((r) => (beat = r));
    const hub = new StreamHub(() => Promise.resolve([]), (what, e) => reported.push({ what, error: e }), 1);
    const res = new FakeRes();
    const write = res.write.bind(res);
    res.write = (s: string) => {
      if (s.startsWith(': keep-alive')) beat();
      return write(s);
    };
    await hub.follow('r1', 0, asRes(res));
    await ticked;
    hub.close();
    expect(res.ended).toBe(true);
  });

  it('over HTTP: a client resumes with Last-Event-ID and gets only what it lacks', async () => {
    const e = await engine();
    try {
      await e.send(command('start', 'run1', { ...startBody(e.clone.base), plan: startBody(e.clone.base).plan }));
      await settled(e, 'run1');
      const ctl = new AbortController();
      const r = await fetch(`${e.url}/v1/runs/run1/stream`, { headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': 'engine-api/1.0', 'last-event-id': '2' }, signal: ctl.signal });
      expect(r.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      const reader = r.body?.getReader();
      if (reader === undefined) throw new Error('no body');
      let text = '';
      const total = e.host.get('run1')?.state.seq ?? 0;
      while (!text.includes(`id: ${String(total)}\n`)) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value as Uint8Array);
      }
      ctl.abort();
      const ids = [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
      expect(ids).toEqual(Array.from({ length: total - 2 }, (_, i) => i + 3));
    } finally {
      await e.close();
    }
  });

  it('over HTTP: at most so many streams per run', async () => {
    const e = await engine();
    const open: ClientRequest[] = [];
    try {
      await e.send(command('start', 'run1', startBody(e.clone.base)));
      await settled(e, 'run1');
      // each stream on its own connection, held open until the test lets it go
      const follow = (): Promise<number> =>
        new Promise((resolve, reject) => {
          const req = request(`${e.url}/v1/runs/run1/stream`, { agent: false, headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': 'engine-api/1.0' } }, (res) => {
            resolve(res.statusCode ?? 0);
          });
          req.on('error', reject);
          open.push(req);
          req.end();
        });
      for (let i = 0; i < ENGINE_API_LIMITS.streamsPerRun; i++) expect(await follow()).toBe(200);
      expect((await e.get('/v1/runs/run1/stream')).status).toBe(503);
    } finally {
      for (const r of open) r.destroy();
      await e.close();
    }
  });
});
