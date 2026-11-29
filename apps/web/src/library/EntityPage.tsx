/**
 * A Library entity as written (docs/03 §3.1): head, the definition, and a right rail "Used in"
 * with every block as a link into its workflow. Edit opens the same page in form mode.
 */
import type { AgentDef, ArtifactType, RuleDef, ScriptDef, SkillDef, Slug, WorkflowFile } from '@flowbench/schema';
import type { ReactNode } from 'react';
import { useEditor } from '../store/editor';
import { entityOf, usagesOf, type AnyEntity } from '../store/ops';
import { href } from '../store/route';
import { Chip, StepChip, Token, TypeTile } from '../ui/Chip';
import { Empty } from '../ui/controls';
import { Markdown } from '../ui/Markdown';
import { ENTITY, type EntityKind } from '../ui/types';
import { EntityForm } from './EntityForm';
import { FROM_WORDS, TARGET_NAME, modelOn, targetsOf } from '../targets/targets';
import { ArtifactStructure, CLAUDE_TOOLS, CompiledAgentFile, CompiledFile, DelegatedCallout, FilesView, ScriptPeek, modelWords, scriptTarget } from './content';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="fb-dl">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const none = <span className="x-none">none</span>;
const tokens = (xs: string[] | undefined, tone?: 'allow' | 'ask' | 'deny') => (xs?.length ? <span className="fb-chiprow">{xs.map((x) => <Token key={x} {...(tone ? { tone } : {})}>{x}</Token>)}</span> : none);
const chips = (kind: EntityKind, xs: string[] | undefined) => (xs?.length ? <span className="fb-chiprow">{xs.map((x) => <Chip key={x} kind={kind} name={x} />)}</span> : none);

function AgentView({ a }: { a: AgentDef }) {
  const rules = useEditor((s) => s.doc.library.rules);
  const doc = useEditor((s) => s.doc);
  const targets = targetsOf(doc);
  const applying = rules.filter((r) => !a.rules?.includes(r.name) && (r.appliesTo === '*' || r.appliesTo.includes(a.name)));
  const own = (a.rules ?? []).map((n) => rules.find((r) => r.name === n) ?? { name: n, text: '', appliesTo: [] as Slug[] });
  return (
    <>
      <section className="fb-card">
        <h3>Role</h3>
        {a.system.trim() ? <Markdown text={a.system} /> : <Empty>No role prompt yet. Edit the agent to write one.</Empty>}
      </section>
      <section className="fb-card">
        <h3>Model</h3>
        <dl>
          <Row label="Model">
            <Token>{a.model ?? 'inherit'}</Token> <span className="x-via">{modelWords(a.model)}</span>
          </Row>
          {targets.length > 1 || targets[0]?.id !== 'claude'
            ? targets.map((t) => {
                const m = modelOn(a, t);
                return (
                  <Row key={t.id} label={`On ${TARGET_NAME[t.id]}`}>
                    {m.model ? <Token>{m.model}</Token> : <span className="x-none">{m.from === 'session' ? 'inherit' : 'default'}</span>} <span className="x-via">from {FROM_WORDS[m.from]}</span>
                  </Row>
                );
              })
            : null}
          {a.effort ? <Row label="Effort">{a.effort}</Row> : null}
          {a.limits?.maxTurns ? <Row label="Max turns">{a.limits.maxTurns}</Row> : null}
        </dl>
      </section>
      <section className="fb-card">
        <h3>What it can use</h3>
        <dl>
          <Row label="Skills">{chips('skill', a.skills)}</Row>
          <Row label="Rules">
            {own.length || applying.length ? (
              <ul className="fb-rulelist">
                {[...own, ...applying].map((r) => (
                  <li key={r.name}>
                    <Chip kind="rule" name={r.name} title={own.includes(r) ? undefined : `Rules ${r.name} · ${r.appliesTo === '*' ? 'applies to every agent' : 'applies to this agent'}`} />
                    <span className="x-text">{r.text || <span className="x-none">no text yet</span>}</span>
                  </li>
                ))}
              </ul>
            ) : (
              none
            )}
          </Row>
          <Row label="Tools">
            {a.tools ? (
              tokens(a.tools)
            ) : (
              <span className="fb-stack">
                <span className="x-via">Every Claude Code tool (none listed, so it gets them all):</span>
                {tokens(CLAUDE_TOOLS.filter((t) => !a.disallowedTools?.includes(t)))}
              </span>
            )}
          </Row>
          {a.disallowedTools?.length ? <Row label="Never">{tokens(a.disallowedTools, 'deny')}</Row> : null}
          {a.permissions?.allow?.length ? <Row label="Allow">{tokens(a.permissions.allow, 'allow')}</Row> : null}
          {a.permissions?.ask?.length ? <Row label="Ask first">{tokens(a.permissions.ask, 'ask')}</Row> : null}
          {a.permissions?.deny?.length ? <Row label="Deny">{tokens(a.permissions.deny, 'deny')}</Row> : null}
        </dl>
      </section>
      <section className="fb-card">
        <h3>Its bounds</h3>
        <dl>
          <Row label="Workspace">{a.workspace ?? 'shared'}</Row>
          <Row label="Memory">{a.memory ?? 'none'}</Row>
          <Row label="Hooks">
            {a.hooks?.length ? (
              <span className="fb-stack">
                {a.hooks.map((h, i) => (
                  <span key={i} className="fb-chiprow">
                    <Token>{h.event}</Token>
                    {h.matcher ? <Token>{h.matcher}</Token> : null}
                    <span aria-hidden>→</span>
                    <Chip kind="script" name={h.script} />
                  </span>
                ))}
              </span>
            ) : (
              none
            )}
          </Row>
        </dl>
      </section>
      <FilesView files={a.files} target={(f) => `.flowbench/files/${a.name}/${f.path}`} />
      <CompiledAgentFile a={a} />
    </>
  );
}

function SkillView({ s }: { s: SkillDef }) {
  const doc = useEditor((st) => st.doc);
  const dir = `${doc.harness.namespace ?? ''}${s.name}`;
  return (
    <>
      <section className="fb-card">
        <h3>SKILL.md</h3>
        {s.instructions.trim() ? <Markdown text={s.instructions} /> : <Empty>No instructions yet.</Empty>}
      </section>
      <section className="fb-card">
        <dl>
          <Row label="Invoked by">{{ auto: 'the model only', manual: 'you only (slash command)', both: 'the model or you' }[s.invocation ?? 'both']}</Row>
          <Row label="Runs">{s.context === 'fork' ? 'in its own context' : 'inline'}</Row>
          <Row label="Tools">{tokens(s.allowedTools)}</Row>
        </dl>
      </section>
      <FilesView files={s.files} target={(f) => `.claude/skills/${dir}/${f.path}`} />
      <CompiledFile doc={doc} path={`payload/claude/skills/${dir}/SKILL.md`} title="The SKILL.md Claude Code reads" />
    </>
  );
}

function RuleView({ r }: { r: RuleDef }) {
  return (
    <section className="fb-card">
      <p className="fb-quote">{r.text || <em>No text yet.</em>}</p>
      <dl>
        <Row label="Applies to">{r.appliesTo === '*' ? 'Every agent' : chips('agent', r.appliesTo)}</Row>
        {r.check ? null : <Row label="Checked by"><span className="x-none">words only</span></Row>}
      </dl>
      {r.check ? <ScriptPeek name={r.check} label="Checked by" /> : null}
    </section>
  );
}

function ArtifactView({ a }: { a: ArtifactType }) {
  return (
    <>
    <ArtifactStructure a={a} />
    <section className="fb-card">
      <dl>
        <Row label="Format">{a.format}</Row>
        <Row label="Lives at">
          <code>{a.path ?? `.work/runs/{run}/${a.name}.${a.format === 'json' ? 'json' : 'md'}`}</code>
          {a.path ? null : <span className="x-none"> (default)</span>}
        </Row>
        {a.validator ? null : <Row label="Validated by">{none}</Row>}
      </dl>
    </section>
    </>
  );
}

function ScriptView({ s }: { s: ScriptDef }) {
  return (
    <section className="fb-card">
      <DelegatedCallout s={s} />
      <dl>
        <Row label="Runtime">{s.runtime}</Row>
        <Row label="Lands at">
          <code>{scriptTarget(s)}</code>
        </Row>
      </dl>
      <pre className="fb-pre">{s.body || '(empty)'}</pre>
    </section>
  );
}

/** Library entities that point at this one (agents with a skill, rules checked by a script…). */
function referencedBy(doc: WorkflowFile, kind: EntityKind, name: Slug): Array<{ kind: EntityKind; name: Slug; via: string }> {
  const L = doc.library;
  const out: Array<{ kind: EntityKind; name: Slug; via: string }> = [];
  if (kind === 'skill') for (const a of L.agents) if (a.skills?.includes(name)) out.push({ kind: 'agent', name: a.name, via: 'preloads it' });
  if (kind === 'rule') for (const a of L.agents) if (a.rules?.includes(name)) out.push({ kind: 'agent', name: a.name, via: 'follows it' });
  if (kind === 'agent') for (const r of L.rules) if (r.appliesTo === '*' || r.appliesTo.includes(name)) out.push({ kind: 'rule', name: r.name, via: r.appliesTo === '*' ? 'applies to every agent' : 'applies to it' });
  if (kind === 'script') {
    for (const r of L.rules) if (r.check === name) out.push({ kind: 'rule', name: r.name, via: 'checks it' });
    for (const a of L.artifacts) if (a.validator === name) out.push({ kind: 'artifact', name: a.name, via: 'validates it' });
    for (const a of L.agents) if (a.hooks?.some((h) => h.script === name)) out.push({ kind: 'agent', name: a.name, via: 'hook' });
  }
  return out;
}

function UsedIn({ doc, kind, name }: { doc: WorkflowFile; kind: EntityKind; name: Slug }) {
  const uses = usagesOf(doc, kind, name);
  const refs = referencedBy(doc, kind, name);
  const byWf = [...new Set(uses.map((u) => u.workflow))];
  return (
    <aside className="fb-rail">
      <h3>Used in</h3>
      {uses.length ? (
        byWf.map((w) => (
          <div key={w} className="x-wf">
            <a className="x-wfname" href={href({ screen: 'workflow', workflow: w })}>
              {uses.find((u) => u.workflow === w)!.workflowName}
            </a>
            <ul>
              {uses
                .filter((u) => u.workflow === w)
                .map((u) => (
                  <li key={u.step}>
                    <StepChip step={{ id: u.step, name: u.stepName, kind: u.kind }} workflow={w} />
                    <span className="x-via">{u.via}</span>
                  </li>
                ))}
            </ul>
          </div>
        ))
      ) : (
        <p className="x-none">No block uses it yet.</p>
      )}
      {refs.length ? (
        <>
          <h3>In the Library</h3>
          <ul>
            {refs.map((r) => (
              <li key={`${r.kind}:${r.name}`}>
                <Chip kind={r.kind} name={r.name} />
                <span className="x-via">{r.via}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </aside>
  );
}

export function EntityPage({ kind, name }: { kind: EntityKind; name: Slug; edit?: boolean }) {
  const doc = useEditor((s) => s.doc);
  // One Edit for the whole workflow (header): while it is on, every entity page is its form.
  const edit = useEditor((s) => !!s.draft);
  const e = entityOf(doc, kind, name);
  const m = ENTITY[kind];
  if (!e)
    return (
      <div className="fb-page">
        <Empty>
          There is no {m.word.toLowerCase()} called "{name}" in the Library. <a href={href({ screen: 'library', tab: kind })}>Back to {m.plural}</a>
        </Empty>
      </div>
    );
  const blurb = 'description' in e ? e.description : '';
  return (
    <div className="fb-page fb-entity">
      <div className="x-main">
        <header className="fb-ehead">
          <TypeTile kind={kind} size={40} />
          <div className="x-t">
            <div className="x-kind">{m.word} · Library</div>
            <h1>{e.name}</h1>
            {blurb ? <p>{blurb}</p> : null}
          </div>
          {edit ? null : (
            <div className="x-acts">
              <span className="fb-note">Locked · ✎ Edit at the top unlocks the whole workflow</span>
            </div>
          )}
        </header>
        {edit ? <EntityForm kind={kind} entity={e} /> : <View kind={kind} e={e} />}
      </div>
      <UsedIn doc={doc} kind={kind} name={e.name} />
    </div>
  );
}

function View({ kind, e }: { kind: EntityKind; e: AnyEntity }) {
  switch (kind) {
    case 'agent':
      return <AgentView a={e as AgentDef} />;
    case 'skill':
      return <SkillView s={e as SkillDef} />;
    case 'rule':
      return <RuleView r={e as RuleDef} />;
    case 'artifact':
      return <ArtifactView a={e as ArtifactType} />;
    case 'script':
      return <ScriptView s={e as ScriptDef} />;
  }
}
