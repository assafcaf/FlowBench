/**
 * `Workers` carried over a message channel in the `worker/1` contract (docs/engine-service-spec.md
 * ES19, finding F16). `remoteWorkers` is the engine's side: it looks like any `Workers`, and sends
 * each effect as a `perform`. `serveWorkers` is the worker's side: it takes `perform`s and does
 * them with real `Workers`. Each side proves every message it receives (R4); a message that breaks
 * the contract fails the call it names, or is reported when it names none.
 *
 * The channel is anything that carries JSON values in order: a child process's IPC, a socket, or
 * a pair of in-memory queues in tests.
 */
import { FromWorker, ToWorker, WorkerHello, WORKER_CONTRACT, WORKER_SERVICE, welcome, type EffectInput, type EffectResult, type PermissionAsk } from '@flowbench/contracts';
import type { WorkerCtx, Workers } from '@flowbench/engine';

export interface Channel {
  send(message: unknown): void;
  onMessage(receive: (message: unknown) => void): void;
}

/** A call's id named in a message that failed its contract, if it names one. */
function callOf(m: unknown): string | undefined {
  return typeof m === 'object' && m !== null && 'call' in m && typeof m.call === 'string' ? m.call : undefined;
}

interface Open {
  ctx: WorkerCtx;
  resolve: (r: EffectResult) => void;
  reject: (e: Error) => void;
}

/**
 * The engine's side. Calls wait for the worker's `hello`; a worker that speaks another major is
 * refused and every call fails, naming both contracts.
 */
export function remoteWorkers(channel: Channel, report: (what: string, error: unknown) => void): Workers {
  const open = new Map<string, Open>();
  let greet: (v: undefined | Error) => void = () => undefined;
  const hello = new Promise<undefined | Error>((r) => (greet = r));

  channel.onMessage((raw) => {
    const typed = typeof raw === 'object' && raw !== null && 'type' in raw ? raw.type : undefined;
    if (typed === 'hello') {
      const parsed = WorkerHello.safeParse(raw);
      if (!parsed.success) {
        channel.send({ type: 'refused', message: 'The hello does not hold to worker/1.' });
        greet(new Error('The worker said hello in a shape worker/1 does not have.'));
        return;
      }
      const h = parsed.data;
      const a = welcome({ service: h.service, contract: h.contract, client: h.client, capabilities: h.capabilities }, WORKER_CONTRACT);
      if (a.ok) {
        channel.send({ type: 'welcome', contract: WORKER_CONTRACT });
        greet(undefined);
      } else {
        channel.send({ type: 'refused', message: a.error.message });
        greet(new Error(a.error.message));
      }
      return;
    }
    const m = FromWorker.safeParse(raw);
    if (!m.success) {
      const id = callOf(raw);
      const c = id === undefined ? undefined : open.get(id);
      if (c !== undefined && id !== undefined) {
        open.delete(id);
        c.reject(new Error(`The worker broke worker/1: ${m.error.issues[0]?.message ?? 'its message has the wrong shape'}.`));
      } else report('A worker message that breaks worker/1 and names no open call', m.error);
      return;
    }
    const msg = m.data;
    const c = open.get(msg.call);
    if (c === undefined) return; // late: its call is answered or given up
    switch (msg.type) {
      case 'progress':
        c.ctx.progress(msg.progress);
        return;
      case 'permission': {
        const ask: PermissionAsk = { title: msg.title, options: msg.options, ...(msg.detail !== undefined ? { detail: msg.detail } : {}) };
        c.ctx.permission(ask).then(
          (option) => {
            channel.send({ type: 'answer', call: msg.call, ask: msg.ask, ...(option !== undefined ? { option } : {}) });
          },
          (e: unknown) => {
            report(`A permission of call ${msg.call}`, e);
          },
        );
        return;
      }
      case 'steerable':
        c.ctx.onMessage(
          msg.steerable
            ? (text) => {
                channel.send({ type: 'steer', call: msg.call, text });
                return true;
              }
            : () => false,
        );
        return;
      case 'done':
        open.delete(msg.call);
        c.resolve(msg.result);
        return;
      case 'failed':
        open.delete(msg.call);
        c.reject(new Error(msg.error));
        return;
    }
  });

  return {
    async perform(effect: EffectInput, ctx: WorkerCtx): Promise<EffectResult> {
      const refused = await hello;
      if (refused !== undefined) throw refused;
      return new Promise<EffectResult>((resolve, reject) => {
        open.set(ctx.id, { ctx, resolve, reject });
        ctx.signal.addEventListener('abort', () => {
          if (open.has(ctx.id)) channel.send({ type: 'abort', call: ctx.id });
        });
        channel.send({ type: 'perform', call: ctx.id, runId: ctx.runId, effect, pinned: ctx.pinned });
      });
    },
  };
}


/**
 * The worker's side: says hello, then does each `perform` with `workers`, answering `done` or
 * `failed` once per call.
 */
export function serveWorkers(channel: Channel, workers: Workers, name: string, report: (what: string, error: unknown) => void): void {
  const calls = new Map<string, { stop: AbortController; asks: Map<number, (o: string | undefined) => void>; steer: ((t: string) => boolean) | undefined }>();
  channel.onMessage((raw) => {
    const m = ToWorker.safeParse(raw);
    if (!m.success) {
      // the same rule as the engine's side: a broken message fails the call it names, so the
      // engine is never left waiting on a call this side could not take
      const id = callOf(raw);
      if (id === undefined) {
        report('An engine message that breaks worker/1 and names no call', m.error);
        return;
      }
      calls.get(id)?.stop.abort();
      calls.delete(id);
      channel.send({ type: 'failed', call: id, error: `The engine broke worker/1: ${m.error.issues[0]?.message ?? 'its message has the wrong shape'}.` });
      return;
    }
    const msg = m.data;
    switch (msg.type) {
      case 'welcome':
        return;
      case 'refused':
        report('The engine refused this worker', new Error(msg.message));
        return;
      case 'abort':
        calls.get(msg.call)?.stop.abort();
        return;
      case 'answer': {
        const call = calls.get(msg.call);
        const back = call?.asks.get(msg.ask);
        call?.asks.delete(msg.ask);
        back?.(msg.option);
        return;
      }
      case 'steer':
        calls.get(msg.call)?.steer?.(msg.text);
        return;
      case 'perform': {
        if (calls.has(msg.call)) return; // the same call twice is one call
        const state = { stop: new AbortController(), asks: new Map<number, (o: string | undefined) => void>(), steer: undefined as ((t: string) => boolean) | undefined };
        calls.set(msg.call, state);
        let asked = 0;
        const ctx: WorkerCtx = {
          runId: msg.runId,
          id: msg.call,
          pinned: { harness: msg.pinned.harness, place: msg.pinned.place, ...(msg.pinned.layout !== undefined ? { layout: msg.pinned.layout } : {}) },
          signal: state.stop.signal,
          progress: (p) => {
            channel.send({ type: 'progress', call: msg.call, progress: p });
          },
          permission: (p) =>
            new Promise<string | undefined>((resolve) => {
              asked += 1;
              state.asks.set(asked, resolve);
              channel.send({ type: 'permission', call: msg.call, ask: asked, ...p });
            }),
          onMessage: (take) => {
            state.steer = take;
            channel.send({ type: 'steerable', call: msg.call, steerable: true });
          },
        };
        workers.perform(msg.effect, ctx).then(
          (result) => {
            calls.delete(msg.call);
            channel.send({ type: 'done', call: msg.call, result });
          },
          (e: unknown) => {
            calls.delete(msg.call);
            channel.send({ type: 'failed', call: msg.call, error: e instanceof Error && e.message.length > 0 ? e.message : `The worker failed: ${String(e)}` });
          },
        );
        return;
      }
    }
  });
  channel.send({ type: 'hello', service: WORKER_SERVICE, contract: WORKER_CONTRACT, client: name, capabilities: [] });
}
