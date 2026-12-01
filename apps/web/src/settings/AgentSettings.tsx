/**
 * Assistant settings (#/settings): which coding agent the Assistant runs and with which model.
 * Coding agents are the ones FlowBench can drive over ACP; each shows whether it is installed here, how it signs in
 * (its own subscription login, or an API key already in the environment), and its models, read
 * from the agent itself by "Test". FlowBench never asks for or stores keys.
 */
import { useEffect, useState } from 'react';
import { Badge } from '../ui/Chip';
import { Button } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { chatStore } from '../claude/chat';
import { claudeStatus, forgetReadDir } from '../claude/client';
import { cacheModels, cachedModels, loadAgents, saveConfig, testAgent, type AgentId, type AgentStatus, type ModelChoice, type PanelConfig, type TestResult } from '../claude/agents';

type Load = { state: 'loading' } | { state: 'off' } | { state: 'ready'; agents: AgentStatus[]; saved: PanelConfig };

function AgentCard({
  a,
  chosen,
  model,
  models,
  test,
  testing,
  onChoose,
  onModel,
  onTest,
}: {
  a: AgentStatus;
  chosen: boolean;
  model: string | undefined;
  models: ModelChoice[] | undefined;
  test: TestResult | undefined;
  testing: boolean;
  onChoose: () => void;
  onModel: (m: string | undefined) => void;
  onTest: () => void;
}) {
  return (
    <section className={`fb-agent${chosen ? ' is-on' : ''}${a.installed ? '' : ' is-missing'}`} aria-label={a.name}>
      <label className="x-pick">
        <input type="radio" name="agent" checked={chosen} disabled={!a.installed} onChange={onChoose} />
        <span className="x-name">{a.name}</span>
        <span className="x-vendor">{a.vendor}</span>
        <Badge tone={a.installed ? 'done' : 'neutral'} className={`x-state ${a.installed ? 'is-ok' : 'is-off'}`}>
          {a.installed ? 'Installed' : 'Not installed'}
        </Badge>
      </label>
      <dl className="fb-dl">
        <dt>Sign-in</dt>
        <dd>
          {a.subscription}. To sign in with a subscription, run <code>{a.login}</code> in a terminal once.
          {a.apiKeys.length ? (
            <>
              {' '}
              An API key is set for the editor (<code>{a.apiKeys.join(', ')}</code>), so it may use that instead.
            </>
          ) : null}
        </dd>
        {!a.installed ? (
          <>
            <dt>Install</dt>
            <dd>
              <code>{a.install}</code>, then reload this page.
            </dd>
          </>
        ) : null}
        <dt>Runs</dt>
        <dd>{a.runs ? `Runs workflows whose harnesses include ${a.name}, and the Assistant.` : 'The Assistant only: it cannot run workflow steps yet.'}</dd>
        <dt>Model</dt>
        <dd>
          {models?.length ? (
            <select className="fb-input" value={model ?? ''} onChange={(e) => onModel(e.target.value || undefined)} aria-label={`${a.name} model`}>
              <option value="">Its default model</option>
              {models.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.name}
                  {m.description ? ` · ${m.description}` : ''}
                </option>
              ))}
            </select>
          ) : (
            <span className="x-h">{model ? <code>{model}</code> : 'Its default model'}. Press Test to load the models this agent offers you.</span>
          )}
        </dd>
      </dl>
      <div className="x-acts">
        <Button small disabled={!a.installed || testing} onClick={onTest} title="Start it, open a session and read its models. Uses no tokens.">
          {testing ? 'Testing…' : 'Test'}
        </Button>
        {test ? (
          test.ok ? (
            <span className="x-ok" role="status">
              <Icon name="check" size={14} /> Works{test.version ? ` (version ${test.version})` : ''}{test.models ? `, ${test.models.options.length} models` : ''}.
            </span>
          ) : (
            <span className="x-err" role="alert">
              <Icon name="error" size={14} /> {test.error}
            </span>
          )
        ) : null}
      </div>
    </section>
  );
}

export function AgentSettings() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [draft, setDraft] = useState<PanelConfig | null>(null);
  const [models, setModels] = useState(cachedModels);
  const [tests, setTests] = useState<Partial<Record<AgentId, TestResult>>>({});
  const [testing, setTesting] = useState<AgentId | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [allowed, setAllowed] = useState<string[]>([]);

  useEffect(() => {
    void claudeStatus().then((s) => setAllowed(s.allowedDirs ?? []));
  }, []);
  useEffect(() => {
    loadAgents()
      .then((r) => {
        setLoad({ state: 'ready', agents: r.agents, saved: r.config });
        setDraft(r.config);
      })
      .catch(() => setLoad({ state: 'off' }));
  }, []);

  if (load.state === 'loading') return <div className="fb-mount fb-settings"><p className="x-h">Looking for coding agents on this machine…</p></div>;
  if (load.state === 'off' || !draft)
    return (
      <div className="fb-mount fb-settings">
        <p>Assistant settings need the local server. Start the editor with <code>npm run dev</code>.</p>
      </div>
    );

  const changed = JSON.stringify(draft) !== JSON.stringify(load.saved);
  const test = async (id: AgentId) => {
    setTesting(id);
    try {
      const r = await testAgent(id);
      setTests((t) => ({ ...t, [id]: r }));
      if (r.ok && r.models) {
        cacheModels(id, r.models.options);
        setModels(cachedModels());
      }
    } catch (e) {
      setTests((t) => ({ ...t, [id]: { ok: false, error: (e as Error).message } }));
    } finally {
      setTesting(null);
    }
  };
  const save = async () => {
    try {
      const saved = await saveConfig(draft);
      setLoad({ ...load, saved });
      setDraft(saved);
      setNote('Saved. The next message uses it.');
      const s = await claudeStatus();
      chatStore().getState().setAvailable(s.available, s.readDirs, s.agentName ? `${s.agentName}${s.model ? ` · ${s.model}` : ''}` : undefined);
    } catch (e) {
      setNote(`Not saved: ${(e as Error).message}`);
    }
  };

  return (
    <div className="fb-mount fb-settings">
      <p className="x-lede">
        The Assistant runs one of these coding agents on this machine, with its own sign-in.
      </p>
      {load.agents.map((a) => (
        <AgentCard
          key={a.id}
          a={a}
          chosen={draft.agent === a.id}
          model={draft.models[a.id]}
          models={models[a.id]}
          test={tests[a.id]}
          testing={testing === a.id}
          onChoose={() => setDraft({ ...draft, agent: a.id })}
          onModel={(m) => {
            const next = { ...draft.models };
            if (m) next[a.id] = m;
            else delete next[a.id];
            setDraft({ ...draft, models: next });
          }}
          onTest={() => void test(a.id)}
        />
      ))}
      <div className="x-save">
        <Button kind="primary" disabled={!changed} onClick={() => void save()}>
          Save
        </Button>
        {changed ? <span className="x-h">Unsaved changes</span> : null}
        {note ? <span className="x-h" role="status">{note}</span> : null}
      </div>
      <p className="x-h">Saved in <code>.flowbench/config.json</code> on this machine, without keys.</p>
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
                      .catch((e: Error) => setNote(`Not changed: ${e.message}`))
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
    </div>
  );
}
