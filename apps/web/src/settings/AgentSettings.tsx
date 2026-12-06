/**
 * Assistant settings (#/settings): the agent the Assistant service runs, checked on demand, the
 * model you want it to use, and the folders it reads without asking. All of it is the Assistant
 * service's, through the Gateway (assistant-api/1.3), so the page works wherever FlowBench runs:
 * one machine, containers or a server. Which agent runs is the service's configuration
 * (FLOWBENCH_ASSISTANT_AGENT); the model is each person's own. FlowBench never asks for or stores keys.
 */
import { useEffect, useState } from 'react';
import type { AgentCheck } from '@flowbench/contracts';
import { Badge } from '../ui/Chip';
import { Button } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { chatStore } from '../claude/chat';
import { assistantStatus, forgetReadDir } from '../claude/client';
import { checkAgent, modelRows, readSettings, saveSettings } from '../claude/settings';
import { errorText } from '../server/http';
import { LiveSettings } from './LiveSettings';
import { RunsSettings } from './RunsSettings';

type Check = { state: 'checking' } | { state: 'done'; check: AgentCheck } | { state: 'unreachable'; error: string };
type Saved = { state: 'loading' } | { state: 'ready'; model: string | null } | { state: 'unreachable'; error: string };

const UNREACHABLE = 'The Assistant service does not answer. Check that FlowBench is running, then reload this page.';

function AgentCard({ check, onCheck }: { check: Check; onCheck: () => void }) {
  const c = check.state === 'done' ? check.check : undefined;
  return (
    <section className="fb-agent is-on" aria-label="The Assistant's agent">
      <div className="x-pick">
        <span className="x-name">{c?.ok ? c.name : 'The agent'}</span>
        {c?.ok && c.version ? <span className="x-vendor">version {c.version}</span> : null}
        {check.state === 'checking' ? (
          <Badge className="x-state">Checking…</Badge>
        ) : c?.ok ? (
          <Badge tone="done" className="x-state is-ok">
            Works
          </Badge>
        ) : (
          <Badge tone="failed" className="x-state is-off">
            Not working
          </Badge>
        )}
      </div>
      <dl className="fb-dl">
        {c?.ok ? (
          <>
            <dt>Sign-in</dt>
            <dd>{c.signIn.length ? `It signs in with ${c.signIn.join(' or ')}, on the machine the Assistant runs on.` : 'It signs in on the machine the Assistant runs on.'}</dd>
          </>
        ) : null}
        <dt>Which agent</dt>
        <dd>
          Every person's conversations use it. It is set where the Assistant service is configured, in <code>FLOWBENCH_ASSISTANT_AGENT</code>.
        </dd>
      </dl>
      <div className="x-acts">
        <Button small disabled={check.state === 'checking'} onClick={onCheck} title="Start the agent, open a session and read its models. Uses no tokens.">
          {check.state === 'checking' ? 'Checking…' : 'Check again'}
        </Button>
        {check.state === 'unreachable' ? (
          <span className="x-err" role="alert">
            <Icon name="error" size={14} /> {check.error}
          </span>
        ) : c && !c.ok ? (
          <span className="x-err" role="alert">
            <Icon name="error" size={14} /> {c.error}
          </span>
        ) : c?.ok ? (
          <span className="x-ok" role="status">
            <Icon name="check" size={14} /> Checked {new Date(c.checkedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
            {c.models ? `, ${String(c.models.options.length)} models` : ''}.
          </span>
        ) : null}
      </div>
    </section>
  );
}

export function AgentSettings() {
  const [check, setCheck] = useState<Check>({ state: 'checking' });
  const [saved, setSaved] = useState<Saved>({ state: 'loading' });
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [allowed, setAllowed] = useState<string[]>([]);

  const runCheck = () => {
    setCheck({ state: 'checking' });
    checkAgent()
      .then((c) => setCheck({ state: 'done', check: c }))
      .catch((e: unknown) => setCheck({ state: 'unreachable', error: errorText(e, UNREACHABLE) }));
  };
  useEffect(() => {
    runCheck();
    readSettings()
      .then((s) => {
        setSaved({ state: 'ready', model: s.model });
        setDraft(s.model);
      })
      .catch((e: unknown) => setSaved({ state: 'unreachable', error: errorText(e, UNREACHABLE) }));
    void assistantStatus().then((s) => setAllowed(s.allowedDirs));
  }, []);

  if (saved.state === 'unreachable')
    return (
      <div className="fb-mount fb-settings">
        <p role="alert">{saved.error}</p>
      </div>
    );

  const models = check.state === 'done' && check.check.ok ? check.check.models : null;
  const rows = modelRows(models, saved.state === 'ready' ? saved.model : null);
  const changed = saved.state === 'ready' && draft !== saved.model;
  const save = async () => {
    try {
      const s = await saveSettings({ model: draft });
      setSaved({ state: 'ready', model: s.model });
      setDraft(s.model);
      setNote('Saved. Your next message uses it.');
      const st = await assistantStatus();
      chatStore().getState().setAvailable(st.available, st.readDirs);
    } catch (e) {
      setNote(`Not saved: ${errorText(e, UNREACHABLE)}`);
    }
  };

  return (
    <div className="fb-mount fb-settings">
      <p className="x-lede">The Assistant runs this coding agent with its own sign-in. The model you pick here is yours: other people keep theirs.</p>
      <AgentCard check={check} onCheck={runCheck} />
      <section className="x-model" aria-labelledby="fb-model-h">
        <h3 id="fb-model-h">Your model</h3>
        {models === null && check.state === 'done' && check.check.ok ? <p className="x-h">This agent offers no choice of model.</p> : null}
        <select className="fb-input" value={draft ?? ''} disabled={saved.state !== 'ready' || (models === null && draft === null)} onChange={(e) => setDraft(e.target.value === '' ? null : e.target.value)} aria-label="Model">
          {rows.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        {models === null && check.state === 'checking' ? <p className="x-h">The models show once the check ends.</p> : null}
      </section>
      <div className="x-save">
        <Button kind="primary" disabled={!changed} onClick={() => void save()}>
          Save
        </Button>
        {changed ? <span className="x-h">Unsaved changes</span> : null}
        {note ? (
          <span className="x-h" role="status">
            {note}
          </span>
        ) : null}
      </div>
      <p className="x-h">Kept by the Assistant service for you, without keys.</p>
      <section className="x-files" aria-labelledby="fb-files-h">
        <h3 id="fb-files-h">Files</h3>
        <p className="x-h">The assistant reads what you attach, drop or paste, and any file you name by path. Before it reads anything else, it asks. It never changes files.</p>
        {allowed.length ? (
          <ul className="x-dirs" aria-label="Folders it reads without asking">
            {allowed.map((d) => (
              <li key={d}>
                <Icon name="folder" size={14} />
                <code title={d}>{d}</code>
                <button
                  type="button"
                  className="fb-btn is-quiet is-small"
                  onClick={() =>
                    void forgetReadDir(d)
                      .then(setAllowed)
                      .catch((e: unknown) => setNote(`Not changed: ${errorText(e, UNREACHABLE)}`))
                  }
                  aria-label={`Ask again before reading ${d}`}
                  title="Ask again before reading this folder"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      <RunsSettings />
      <LiveSettings />
    </div>
  );
}
