/**
 * Settings › Runs (ADR-0046): the agents that run workflow steps on this machine and whether each
 * is signed in ("can't tell" when its agent does not say), and the secrets tool servers read. The
 * engine keeps both; this page reads and changes them through the Gateway. A secret's value is
 * sent once and never shown again.
 */
import { useEffect, useState } from 'react';
import { harnessName, type Capacity, type MachineReadiness, type SetupView } from '@flowbench/contracts';
import { libraryServers } from '@flowbench/core';
import { useEditor } from '../store/editor';
import { Badge } from '../ui/Chip';
import { Button } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { errorText } from '../server/http';
import { when } from '../home/bits';
import { runHref } from '../store/route';
import { defineInLibrary } from '../library/Shared';
import { capacityLines, elsewhereLine, forgetSignIn, harnessRow, serverRow, startSignIn, unlistedRows, readElsewhere, readReadiness, readServices, readSetup, removeSecret, resetHarness, saveCapacity, saveHarness, saveSecret, type ElsewhereRun, type ServiceRow } from './machine';

const UNREACHABLE = 'The engine does not answer. Check that FlowBench is running, then reload this page.';
const KNOWN = ['claude', 'codex', 'pi'] as const;
const words = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);

type Loaded = { state: 'loading' } | { state: 'ready'; ready: MachineReadiness; setup: SetupView } | { state: 'unreachable'; error: string };

function HarnessForm({ harness, initial, onSaved, onCancel }: { harness: string; initial?: { command: string; args: readonly string[]; readiness?: { command: string; args: readonly string[] } }; onSaved: (v: SetupView) => void; onCancel: () => void }) {
  const [program, setProgram] = useState(initial ? [initial.command, ...initial.args].join(' ') : '');
  const [check, setCheck] = useState(initial?.readiness ? [initial.readiness.command, ...initial.readiness.args].join(' ') : '');
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    const [command, ...args] = words(program);
    const [rc, ...rargs] = words(check);
    if (command === undefined) return setError('Name the program FlowBench starts for this agent.');
    void saveHarness(harness, { command, args, env: {}, ...(rc !== undefined ? { readiness: { command: rc, args: rargs } } : {}) })
      .then(onSaved)
      .catch((e: unknown) => setError(errorText(e, UNREACHABLE)));
  };
  return (
    <div className="x-form">
      <label>
        Program and arguments
        <input className="fb-input is-mono" value={program} onChange={(e) => setProgram(e.target.value)} />
        <span className="fb-hint">e.g. codex-acp</span>
      </label>
      <label>
        Readiness command (exits 0 when signed in)
        <input className="fb-input is-mono" value={check} onChange={(e) => setCheck(e.target.value)} />
        <span className="fb-hint">e.g. codex login status</span>
      </label>
      <div className="x-acts">
        <Button small kind="primary" onClick={save}>
          Save
        </Button>
        <Button small onClick={onCancel}>
          Cancel
        </Button>
        {error ? (
          <span className="x-err" role="alert">
            <Icon name="error" size={14} /> {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** The line and, when open, the list (QA P6-4): what `ElsewhereRuns` draws once it has asked. */
export function ElsewhereView({ found, open, onToggle }: { found: { count: number; runs: readonly ElsewhereRun[] } | { error: string }; open: boolean; onToggle: () => void }) {
  if ('error' in found)
    return (
      <p className="x-h" role="status">
        Could not check for runs kept in another engine store: {found.error}
      </p>
    );
  const line = elsewhereLine(found.count);
  if (line === null) return null;
  const more = found.count - found.runs.length;
  return (
    <div className="x-elsewhere" role="group" aria-label="Runs in another engine store">
      <div className="x-acts">
        <span className="x-h">{line}.</span>
        <Button small onClick={onToggle} aria-expanded={open} title="The engine running now has none of them: they were written to another engine store">
          {open ? 'Hide' : 'Look'}
        </Button>
      </div>
      {open ? (
        <ul className="x-dirs">
          {found.runs.map((r) => (
            <li key={r.rid}>
              <a className="fb-link" href={runHref(r.rid, r.project)}>
                <code>{r.rid}</code>
              </a>
              <span className="x-vendor">
                {r.project ?? 'imported'} · started {when(Date.parse(r.createdAt))}
              </span>
            </li>
          ))}
          {more > 0 ? <li className="x-vendor">and {String(more)} older</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * QA P6-4: runs of the person's that the engine's store does not have, because they were written to
 * another engine store (an older volume, another machine). Never silent: one line with their count,
 * and Look lists them. Nothing when there are none.
 */
/**
 * ADR-0061: how many agent and script steps run at once on this machine. A workflow's fan-out says
 * how many copies it wants; past this number they wait their turn, so the machine stays usable.
 */
function StepsAtOnce({ capacity, onSaved, onError }: { capacity: Capacity; onSaved: (v: SetupView) => void; onError: (text: string) => void }) {
  const [draft, setDraft] = useState(String(capacity.slots));
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(String(capacity.slots)), [capacity.slots]);
  const lines = capacityLines(capacity);
  const n = Number(draft);
  const valid = Number.isInteger(n) && n >= 1 && n <= 256;
  const save = (slots: number | null) => {
    setSaving(true);
    void saveCapacity(slots)
      .then(onSaved)
      .catch((e: unknown) => onError(`Not changed: ${errorText(e, UNREACHABLE)}`))
      .finally(() => setSaving(false));
  };
  return (
    <div className="fb-agent x-cap" aria-label="Steps at once">
      <div className="x-pick">
        <span className="x-name">Steps at once</span>
        <span className="x-vendor" data-load="">
          {lines.now}
        </span>
        <Badge tone="neutral" className="x-state">
          {lines.steps}
        </Badge>
      </div>
      <p className="x-h">{lines.why}</p>
      <div className="x-acts">
        <input className="fb-input x-num" type="number" min={1} max={256} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Steps at once on this machine" aria-invalid={!valid} />
        <Button small disabled={!valid || saving || n === capacity.slots} onClick={() => save(n)}>
          Set
        </Button>
        {capacity.from === 'setup' ? (
          <Button small disabled={saving} onClick={() => save(null)} title="Back to the number worked out from this machine's cores and memory">
            Use {capacity.derived.slots}
          </Button>
        ) : null}
      </div>
      <span className="fb-hint">Copies of a workflow beyond this wait their turn, in order. A running step is never stopped for it.</span>
    </div>
  );
}

function ElsewhereRuns() {
  const [found, setFound] = useState<{ count: number; runs: ElsewhereRun[] } | { error: string } | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void readElsewhere()
      .then(setFound)
      .catch((e: unknown) => setFound({ error: errorText(e, UNREACHABLE) }));
  }, []);
  return found === null ? null : <ElsewhereView found={found} open={open} onToggle={() => setOpen(!open)} />;
}

export function RunsSettings() {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [secret, setSecret] = useState({ name: '', value: '' });
  const [note, setNote] = useState<string | null>(null);
  const [services, setServices] = useState<ServiceRow[] | null>(null);
  // the open project's Library plugins: each of their servers, and what it needs of this machine (ADR-0047)
  const doc = useEditor((s) => s.doc);
  const servers = libraryServers(doc);
  const serverKey = JSON.stringify(servers);

  const load = (fresh: boolean) => {
    setChecking(true);
    void readServices()
      .then(setServices)
      .catch((e: unknown) => setServices([{ name: 'The Gateway', ok: false, reason: errorText(e, UNREACHABLE) }]));
    Promise.all([readReadiness(fresh, servers), readSetup()])
      .then(([ready, setup]) => setLoaded({ state: 'ready', ready, setup }))
      .catch((e: unknown) => setLoaded({ state: 'unreachable', error: errorText(e, UNREACHABLE) }))
      .finally(() => setChecking(false));
  };
  // asked again when the project's servers change, not on every render
  useEffect(() => load(false), [serverKey]);
  const changed = () => {
    setEditing(null);
    load(true);
  };
  /**
   * ADR-0057: the person consents in a tab of their own; the engine keeps the sign-in. The tab is
   * opened on the click (a later open is blocked as a pop-up) and sent to the provider once the
   * engine answers where.
   */
  const signIn = (server: string, def: (typeof servers)[number]['def']) => {
    const tab = window.open('about:blank', '_blank');
    if (tab !== null) tab.opener = null;
    startSignIn(server, def, window.location.origin)
      .then((to) => {
        if (tab === null) setNote(`Your browser blocked the sign-in tab. Open it yourself: ${to}`);
        else {
          tab.location.href = to;
          setNote('Approve FlowBench in the new tab, then press Check again here.');
        }
      })
      .catch((e: unknown) => {
        tab?.close();
        setNote(`Not signed in: ${errorText(e, UNREACHABLE)}`);
      });
  };

  if (loaded.state !== 'ready')
    return (
      <section className="x-runs" aria-labelledby="fb-runs-h">
        <h3 id="fb-runs-h">Runs</h3>
        {loaded.state === 'loading' ? <p className="x-h">Checking the agents that run workflows…</p> : <p role="alert">{loaded.error}</p>}
      </section>
    );

  const { ready, setup } = loaded;
  // P13-2: servers the engine defines and this project's Library does not (ADR-0047)
  const unlisted = unlistedRows(ready, servers.map((x) => x.name));
  const defs = new Map(setup.harnesses.map((h) => [h.harness, h]));
  const absent = KNOWN.filter((h) => !defs.has(h));
  const setSecretNow = () => {
    void saveSecret(secret.name.trim(), secret.value)
      .then(() => {
        setSecret({ name: '', value: '' });
        setNote('Saved. FlowBench keeps it on the engine and never shows it again.');
        load(false);
      })
      .catch((e: unknown) => setNote(`Not saved: ${errorText(e, UNREACHABLE)}`));
  };

  return (
    <section className="x-runs" aria-labelledby="fb-runs-h">
      <h3 id="fb-runs-h">Runs</h3>
      <p className="x-h">The agents that run your workflows' steps, on the machine FlowBench runs them on. A run starts only when the agents it uses are here and signed in.</p>
      <ElsewhereRuns />
      {setup.capacity !== undefined ? <StepsAtOnce capacity={setup.capacity} onSaved={(v) => setLoaded({ ...loaded, setup: v })} onError={setNote} /> : null}
      {ready.harnesses.map((h) => {
        const row = harnessRow(h);
        const def = defs.get(h.harness);
        return (
          <div key={h.harness} className="fb-agent" aria-label={row.name}>
            <div className="x-pick">
              <span className="x-name">{row.name}</span>
              <span className="x-vendor">{row.detail}</span>
              <Badge tone={row.tone} className="x-state">
                {row.state}
              </Badge>
            </div>
            {row.note ? <p className="x-h">{row.note}</p> : null}
            {row.limit ? <p className="x-h">{row.limit}</p> : null}
            {row.todo ? <p className="x-h">{row.todo}</p> : null}
            {editing === h.harness ? (
              <HarnessForm harness={h.harness} {...(def ? { initial: def } : {})} onSaved={changed} onCancel={() => setEditing(null)} />
            ) : (
              <div className="x-acts">
                <Button small onClick={() => setEditing(h.harness)}>
                  Change
                </Button>
                {def?.from === 'setup' ? (
                  <Button small onClick={() => void resetHarness(h.harness).then(changed).catch((e: unknown) => setNote(`Not changed: ${errorText(e, UNREACHABLE)}`))} title="Back to what the engine's environment says">
                    Use the default
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
      {editing !== null && !defs.has(editing) ? <HarnessForm harness={editing} onSaved={changed} onCancel={() => setEditing(null)} /> : null}
      <div className="x-acts">
        <Button small disabled={checking} onClick={() => load(true)} title="Start each agent and ask it. Uses no tokens.">
          {checking ? 'Checking…' : 'Check again'}
        </Button>
        {absent.length > 0 && editing === null ? (
          <select className="fb-input x-add" value="" onChange={(e) => setEditing(e.target.value)} aria-label="Add an agent">
            <option value="">Add an agent…</option>
            {absent.map((h) => (
              <option key={h} value={h}>
                {harnessName(h)}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <h4>Services</h4>
      <p className="x-h">The parts of FlowBench a run goes through, and whether each speaks the version the others need. After an update, restart the one named.</p>
      {services === null ? (
        <p className="x-h">Asking the Gateway…</p>
      ) : (
        <ul className="x-dirs" aria-label="Services">
          {services.map((s) => (
            <li key={s.name}>
              <span>{s.name}</span>
              <Badge tone={s.ok ? 'done' : 'failed'}>{s.ok ? 'Ready' : 'Not ready'}</Badge>
              {s.reason !== undefined ? <span className="x-vendor">{s.reason}</span> : null}
            </li>
          ))}
        </ul>
      )}
      <h4>Tool servers</h4>
      <p className="x-h">The servers this project's plugins define. Every run gets them as the published version pins them; this machine supplies only the secrets and programs they need.</p>
      {servers.length === 0 ? (
        <p className="x-h">This project's plugins define no tool servers.</p>
      ) : (
        <ul className="x-dirs" aria-label="Tool servers">
          {servers.map((x) => {
            const row = serverRow(x, ready);
            const signedInAt = row.signIn?.act === 'sign-out' ? row.signIn.url : undefined;
            return (
              <li key={row.server}>
                <code>{row.server}</code>
                <span className="x-vendor">
                  {row.transport} · {row.plugin}
                  {row.overridden ? " · this machine's own definition" : ''}
                </span>
                <Badge tone={row.tone}>{row.state}</Badge>
                {row.secrets.map((s) => (
                  <span key={s.name} className="x-vendor">
                    <code>{s.name}</code> {s.set ? 'set' : 'not set'}
                  </span>
                ))}
                {row.program ? (
                  <span className="x-vendor">
                    <code>{row.program.command}</code> {row.program.found ? 'found' : 'not on this machine'}
                  </span>
                ) : null}
                {row.note ? <span className="x-h">{row.note}</span> : null}
                {row.signIn?.act === 'sign-in' ? (
                  <Button small onClick={() => signIn(x.name, x.def)}>
                    Sign in
                  </Button>
                ) : null}
                {signedInAt !== undefined ? (
                  <Button small onClick={() => void forgetSignIn(signedInAt).then(() => load(true)).catch((e: unknown) => setNote(`Not signed out: ${errorText(e, UNREACHABLE)}`))}>
                    Sign out
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {unlisted.length > 0 ? (
        <ul className="x-dirs" aria-label="Tool servers only the engine defines">
          {unlisted.map(({ def, ...u }) => (
            <li key={u.server} data-unlisted={u.server}>
              <code>{u.server}</code>
              <span className="x-vendor">{u.transport} · only on the engine</span>
              <Badge tone="failed">Not in the Library</Badge>
              <span className="x-h">{u.message}</span>
              {def ? (
                <Button small onClick={() => void defineInLibrary(def)}>
                  Define it in the Library
                </Button>
              ) : (
                <span className="x-h">{u.todo}</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <h4>Secrets</h4>
      <p className="x-h">Tool servers read these as {'${NAME}'}. They stay on the engine; FlowBench shows only that they are set. A run's agents act as each token, on all it reaches: use a fine-grained token limited to the repositories runs need.</p>
      <ul className="x-dirs" aria-label="Secrets">
        {ready.secrets.map((s) => (
          <li key={s.name}>
            <code>{s.name}</code>
            <Badge tone={s.present ? 'done' : 'failed'}>{s.present ? (s.from === 'environment' ? "Set in the engine's environment" : 'Set') : 'Missing'}</Badge>
            {s.reach !== undefined ? (
              <span className="x-reach" data-reach={s.name}>
                <Badge tone="needs">Reaches {s.reach}</Badge>
              </span>
            ) : null}
            {s.from === 'setup' ? (
              <button type="button" className="fb-btn is-quiet is-small" onClick={() => void removeSecret(s.name).then(() => load(false)).catch((e: unknown) => setNote(`Not removed: ${errorText(e, UNREACHABLE)}`))} aria-label={`Remove ${s.name}`}>
                Remove
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="x-acts x-secret">
        <input className="fb-input is-mono" value={secret.name} onChange={(e) => setSecret({ ...secret, name: e.target.value })} aria-label="Secret name" />
        <input className="fb-input" type="password" autoComplete="off" value={secret.value} onChange={(e) => setSecret({ ...secret, value: e.target.value })} aria-label="Secret value" />
        <Button small disabled={!secret.name.trim() || !secret.value} onClick={setSecretNow}>
          Set
        </Button>
      </div>
      <span className="fb-hint">The secret's name as a tool server reads it, e.g. JIRA_TOKEN.</span>
      {note ? (
        <p className="x-h" role="status">
          {note}
        </p>
      ) : null}
    </section>
  );
}
