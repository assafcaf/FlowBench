/** A worker context as the engine's runtime gives it (runtime.ts `WorkerCtx`), recording what the worker reports. */
export interface Recorded {
  ctx: {
    runId: string;
    id: string;
    signal: AbortSignal;
    progress(p: Record<string, unknown>): void;
    permission(p: { title: string; detail?: string; options: Array<{ id: string; label: string; kind?: string }> }): Promise<string | undefined>;
    onMessage(take: (text: string) => boolean): void;
  };
  abort(): void;
  progress: Array<Record<string, unknown>>;
  permissions: Array<{ title: string; options: Array<{ id: string }> }>;
  /** Send words to the work in flight, as the person would; false when not taken. */
  say(text: string): boolean;
}

let n = 0;
export function recorder(o: { choose?: (options: Array<{ id: string; kind?: string }>) => string | undefined } = {}): Recorded {
  const ac = new AbortController();
  const progress: Recorded['progress'] = [];
  const permissions: Recorded['permissions'] = [];
  let take: ((t: string) => boolean) | undefined;
  return {
    ctx: {
      runId: 'run-w',
      id: `e${++n}`,
      signal: ac.signal,
      progress: (p) => void progress.push(p),
      permission: async (p) => {
        permissions.push(p);
        return (o.choose ?? ((opts) => opts.find((x) => x.kind?.startsWith('allow'))?.id ?? opts[0]?.id))(p.options);
      },
      onMessage: (t) => void (take = t),
    },
    abort: () => ac.abort(),
    progress,
    permissions,
    say: (t) => take?.(t) ?? false,
  };
}
