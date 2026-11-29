/** Form mode of an entity page. Fields that reference another entity show a picker. */
import type { AgentDef, ArtifactType, Effort, RuleDef, ScriptDef, SkillDef, Slug, TargetId } from '@flowbench/schema';
import { FROM_WORDS, TARGET_NAME, modelOn, targetsOf } from '../targets/targets';
import { editor, useEditor } from '../store/editor';
import { entityOf, removeEntity, renameEntity, slugify, uniqueName, entitiesOf, usagesOf, type AnyEntity } from '../store/ops';
import { entityHref, href } from '../store/route';
import { Chip } from '../ui/Chip';
import { Button, CommitInput, Field, Section, Segmented, Stepper, TagInput, TextArea, TextInput } from '../ui/controls';
import { AddButton, ChipRow, RemovableChip } from '../inspector/common';
import type { EntityKind } from '../ui/types';
import { CLAUDE_TOOLS, DelegatedCallout, FilesEditor, ImportButton, runtimeOf, scriptTarget, skeletonOf } from './content';

const TOOLS = CLAUDE_TOOLS;
const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'Stop', 'SubagentStop', 'UserPromptSubmit', 'SessionStart', 'Notification'];

function editEntity<T extends AnyEntity>(kind: EntityKind, name: Slug, fn: (e: T) => void, key?: string) {
  editor()
    .getState()
    .edit((d) => {
      const e = entityOf(d, kind, name);
      if (e) fn(e as T);
    }, key && `lib/${kind}/${name}/${key}`);
}

const setOpt = <T extends object, K extends keyof T>(o: T, k: K, v: T[K] | undefined) => {
  if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete o[k];
  else o[k] = v;
};

export function EntityForm({ kind, entity }: { kind: EntityKind; entity: AnyEntity }) {
  const name = entity.name;
  const st = editor().getState();
  const rename = (v: string) => {
    const doc = editor().getState().doc;
    const to = uniqueName(slugify(v, kind), entitiesOf(doc, kind).map((e) => e.name).filter((n) => n !== name));
    if (to === name) return;
    st.edit((d) => renameEntity(d, kind, name, to));
    history.replaceState(null, '', entityHref(kind, to, true));
    st.navigate({ screen: 'entity', kind, name: to, edit: true });
  };
  const uses = usagesOf(st.doc, kind, name).length;
  return (
    <div className="fb-form">
      <Section title="Identity">
        <Field label="Name" hint="Lower-case letters, digits and dashes. Renaming updates every block that uses it.">
          <CommitInput mono value={name} onCommit={rename} ariaLabel="Name" />
        </Field>
        {'description' in entity ? (
          <Field label="Description" hint={kind === 'agent' ? 'What Claude reads to pick it.' : undefined}>
            <TextArea rows={2} value={entity.description} onChange={(v) => editEntity(kind, name, (e: AgentDef) => (e.description = v), 'desc')} />
          </Field>
        ) : null}
      </Section>
      {kind === 'agent' ? <AgentForm a={entity as AgentDef} /> : null}
      {kind === 'skill' ? <SkillForm s={entity as SkillDef} /> : null}
      {kind === 'rule' ? <RuleForm r={entity as RuleDef} /> : null}
      {kind === 'artifact' ? <ArtifactForm a={entity as ArtifactType} /> : null}
      {kind === 'script' ? <ScriptForm s={entity as ScriptDef} /> : null}
      <div className="fb-actions">
        <Button
          kind="danger"
          small
          onClick={() => {
            st.edit((d) => removeEntity(d, kind, name));
            location.hash = href({ screen: 'library', tab: kind });
            st.toast(`Deleted ${name}${uses ? `; ${uses} block${uses > 1 ? 's' : ''} now point at nothing` : ''}`, true);
          }}
        >
          Delete {name}
        </Button>
        {uses ? <span className="fb-note">Used in {uses} block{uses > 1 ? 's' : ''}: deleting it shows them as problems.</span> : null}
      </div>
    </div>
  );
}

function PickList({ kind, owner, ownerKind, values, field }: { kind: 'skill' | 'rule' | 'agent'; owner: Slug; ownerKind: EntityKind; values: Slug[]; field: string }) {
  const set = (v: Slug[]) => editEntity(ownerKind, owner, (e: AnyEntity) => setOpt(e as unknown as Record<string, unknown>, field, v));
  return (
    <ChipRow>
      {values.map((n) => (
        <RemovableChip key={n} kind={kind} name={n} onRemove={() => set(values.filter((x) => x !== n))} />
      ))}
      <AddButton onClick={() => editor().getState().pick({ kind, title: `Add ${kind === 'rule' ? 'rules' : `a ${kind}`}`, exclude: values, onPick: (n) => set([...values, n]) })}>{kind === 'rule' ? 'Rules' : kind[0]!.toUpperCase() + kind.slice(1)}</AddButton>
    </ChipRow>
  );
}

function ScriptPick({ value, onPick, onClear, title }: { value: Slug | undefined; onPick: (n: Slug) => void; onClear: () => void; title: string }) {
  return (
    <ChipRow>
      {value ? <RemovableChip kind="script" name={value} onRemove={onClear} /> : <span className="x-none">none</span>}
      <AddButton onClick={() => editor().getState().pick({ kind: 'script', title, allowNew: true, onPick })}>{value ? 'Swap' : 'Script'}</AddButton>
    </ChipRow>
  );
}

/** An agent's own model on one target (models[target]); empty = use the target's model map. */
function setAgentModel(e: AgentDef, id: TargetId, v: string) {
  const m = { ...(e.models ?? {}) };
  if (v.trim()) m[id] = v.trim();
  else delete m[id];
  if (Object.keys(m).length) e.models = m;
  else delete e.models;
}

/** One "Model on <target>" row per enabled target, with what it resolves to and why. */
function TargetModels({ a, onSet }: { a: AgentDef; onSet: (id: TargetId, v: string) => void }) {
  const targets = targetsOf(useEditor((s) => s.doc));
  if (targets.length === 1 && targets[0]!.id === 'claude') return null;
  return (
    <div className="fb-tmodels">
      {targets.map((t) => {
        const r = modelOn(a, t);
        return (
          <Field key={t.id} label={`Model on ${TARGET_NAME[t.id]}`} hint={`${r.model ? `Runs ${r.model}` : r.from === 'session' ? 'Inherits the session model' : "Runs the CLI's default"}: from ${FROM_WORDS[r.from]}.`}>
            <TextInput mono value={a.models?.[t.id] ?? ''} placeholder={t.id === 'claude' ? 'same as Model' : 'from the target’s model map'} onChange={(v) => onSet(t.id, v)} />
          </Field>
        );
      })}
    </div>
  );
}

function AgentForm({ a }: { a: AgentDef }) {
  const n = a.name;
  const ed = (fn: (e: AgentDef) => void, key?: string) => editEntity('agent', n, fn, key);
  const model = a.model ?? 'inherit';
  const alias = ['inherit', 'sonnet', 'opus', 'haiku'].includes(model);
  return (
    <>
      <Section title="Role prompt">
        <TextArea mono rows={10} value={a.system} placeholder="You are… (Markdown)" onChange={(v) => ed((e) => (e.system = v), 'system')} />
      </Section>
      <Section title="Model">
        <Field label="Model">
          <Segmented
            label="Model"
            value={alias ? model : 'custom'}
            onChange={(v) => ed((e) => (v === 'custom' ? (e.model = 'claude-') : v === 'inherit' ? delete e.model : (e.model = v)))}
            options={[
              { value: 'inherit', label: 'Inherit' },
              { value: 'sonnet', label: 'Sonnet' },
              { value: 'opus', label: 'Opus' },
              { value: 'haiku', label: 'Haiku' },
              { value: 'custom', label: 'Model id' },
            ]}
          />
        </Field>
        {!alias ? (
          <Field label="Model id">
            <TextInput mono value={model} onChange={(v) => ed((e) => (e.model = v), 'model')} />
          </Field>
        ) : null}
        <TargetModels a={a} onSet={(id, v) => ed((e) => setAgentModel(e, id, v), `models/${id}`)} />
        <Field label="Effort">
          <Segmented<Effort | ''>
            small
            label="Effort"
            value={a.effort ?? ''}
            onChange={(v) => ed((e) => setOpt(e, 'effort', v || undefined))}
            options={[{ value: '', label: 'Default' }, ...(['low', 'medium', 'high', 'xhigh', 'max'] as const).map((x) => ({ value: x, label: x }))]}
          />
        </Field>
        <Field label="Max turns">
          <Stepper ariaLabel="Max turns" min={1} max={500} value={a.limits?.maxTurns} placeholder="none" onChange={(v) => ed((e) => (v ? (e.limits = { maxTurns: v }) : delete e.limits))} />
        </Field>
      </Section>
      <Section title="What it can use">
        <Field label="Skills">
          <PickList kind="skill" owner={n} ownerKind="agent" values={a.skills ?? []} field="skills" />
        </Field>
        <Field label="Rules">
          <PickList kind="rule" owner={n} ownerKind="agent" values={a.rules ?? []} field="rules" />
        </Field>
        <Field label="Tools" hint="Empty = every Claude Code tool. The compiler adds Agent, SendMessage and Bash when a step needs them.">
          <TagInput mono values={a.tools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'tools', v))} />
        </Field>
        <Field label="Never use">
          <TagInput mono values={a.disallowedTools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'disallowedTools', v))} />
        </Field>
        {(['allow', 'ask', 'deny'] as const).map((k) => (
          <Field key={k} label={{ allow: 'Allow', ask: 'Ask first', deny: 'Deny' }[k]} hint={k === 'allow' ? 'Rules such as Bash(git status). Merged into settings.json.' : undefined}>
            <TagInput
              mono
              values={a.permissions?.[k] ?? []}
              onChange={(v) =>
                ed((e) => {
                  const p = { ...(e.permissions ?? {}) };
                  setOpt(p, k, v);
                  setOpt(e, 'permissions', Object.keys(p).length ? p : undefined);
                })
              }
            />
          </Field>
        ))}
      </Section>
      <Section title="Its bounds">
        <Field label="Workspace">
          <Segmented
            label="Workspace"
            value={a.workspace ?? 'shared'}
            onChange={(v) => ed((e) => setOpt(e, 'workspace', v === 'shared' ? undefined : v))}
            options={[
              { value: 'shared', label: 'Shared' },
              { value: 'worktree', label: 'Own worktree' },
              { value: 'readonly', label: 'Read-only' },
            ]}
          />
        </Field>
        <Field label="Memory">
          <Segmented
            label="Memory"
            value={a.memory ?? 'none'}
            onChange={(v) => ed((e) => setOpt(e, 'memory', v === 'none' ? undefined : v))}
            options={(['none', 'project', 'user', 'local'] as const).map((x) => ({ value: x, label: x }))}
          />
        </Field>
        <Field label="Hooks">
          <ul className="fb-hooks">
            {(a.hooks ?? []).map((h, i) => (
              <li key={i}>
                <select className="fb-input" value={h.event} onChange={(e) => ed((x) => (x.hooks![i]!.event = e.target.value))} aria-label="Hook event">
                  {[...new Set([h.event, ...HOOK_EVENTS])].map((ev) => (
                    <option key={ev}>{ev}</option>
                  ))}
                </select>
                <TextInput mono value={h.matcher ?? ''} placeholder="any tool" ariaLabel="Tool matcher" onChange={(v) => ed((x) => setOpt(x.hooks![i]!, 'matcher', v || undefined), `hook${i}`)} />
                <Chip kind="script" name={h.script} />
                <button type="button" className="fb-link" onClick={() => editor().getState().pick({ kind: 'script', title: 'Which script runs on this hook?', onPick: (s) => ed((x) => (x.hooks![i]!.script = s)) })}>
                  Swap
                </button>
                <button type="button" className="fb-x" aria-label="Remove hook" onClick={() => ed((x) => setOpt(x, 'hooks', x.hooks!.filter((_, j) => j !== i)))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
          <AddButton onClick={() => editor().getState().pick({ kind: 'script', title: 'Which script runs on the hook?', allowNew: true, onPick: (s) => ed((x) => (x.hooks = [...(x.hooks ?? []), { event: 'PreToolUse', script: s }])) })}>Hook</AddButton>
        </Field>
      </Section>
      <Section title="Files it carries">
        <p className="fb-note">Reference files the agent reads (checklists, examples). Its prompt is told where they are.</p>
        <FilesEditor files={a.files ?? []} target={(f) => `.flowbench/files/${n}/${f.path}`} onChange={(v) => ed((e) => setOpt(e, 'files', v))} />
      </Section>
    </>
  );
}

function SkillForm({ s }: { s: SkillDef }) {
  const ed = (fn: (e: SkillDef) => void, key?: string) => editEntity('skill', s.name, fn, key);
  const dir = `${editor().getState().doc.harness.namespace ?? ''}${s.name}`;
  return (
    <>
      <Section title="SKILL.md" actions={<ImportButton accept=".md,text/*" onFiles={([f]) => f && ed((e) => (e.instructions = f.text.replace(/^---\n[\s\S]*?\n---\n+/, '')))}>Import a file</ImportButton>}>
        <TextArea mono rows={10} value={s.instructions} onChange={(v) => ed((e) => (e.instructions = v), 'instr')} />
      </Section>
      <Section title="Files it carries">
        <p className="fb-note">Scripts, templates and references next to SKILL.md; the skill can point at them by relative path.</p>
        <FilesEditor files={s.files ?? []} target={(f) => `.claude/skills/${dir}/${f.path}`} onChange={(v) => ed((e) => setOpt(e, 'files', v))} />
      </Section>
      <Section title="How it runs">
        <Field label="Invoked by">
          <Segmented
            label="Invoked by"
            value={s.invocation ?? 'both'}
            onChange={(v) => ed((e) => setOpt(e, 'invocation', v === 'both' ? undefined : v))}
            options={[
              { value: 'both', label: 'Model or you' },
              { value: 'auto', label: 'Model only' },
              { value: 'manual', label: 'You only' },
            ]}
          />
        </Field>
        <Field label="Context">
          <Segmented
            label="Context"
            value={s.context ?? 'inline'}
            onChange={(v) => ed((e) => setOpt(e, 'context', v === 'inline' ? undefined : v))}
            options={[
              { value: 'inline', label: 'Inline' },
              { value: 'fork', label: 'Own context' },
            ]}
          />
        </Field>
        <Field label="Allowed tools">
          <TagInput mono values={s.allowedTools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'allowedTools', v))} />
        </Field>
      </Section>
    </>
  );
}

function RuleForm({ r }: { r: RuleDef }) {
  const ed = (fn: (e: RuleDef) => void, key?: string) => editEntity('rule', r.name, fn, key);
  return (
    <Section title="Rule">
      <Field label="The rule, in words">
        <TextArea rows={3} value={r.text} onChange={(v) => ed((e) => (e.text = v), 'text')} />
      </Field>
      <Field label="Applies to">
        <Segmented
          label="Applies to"
          value={r.appliesTo === '*' ? 'all' : 'some'}
          onChange={(v) => ed((e) => (e.appliesTo = v === 'all' ? '*' : []))}
          options={[
            { value: 'all', label: 'Every agent' },
            { value: 'some', label: 'Some agents' },
          ]}
        />
      </Field>
      {r.appliesTo !== '*' ? <PickList kind="agent" owner={r.name} ownerKind="rule" values={r.appliesTo} field="appliesTo" /> : null}
      <Field label="Checked by" hint="Optional script the agent runs before it reports (exit 0 = kept).">
        <ScriptPick value={r.check} title="Which script checks this rule?" onPick={(n) => ed((e) => (e.check = n))} onClear={() => ed((e) => delete e.check)} />
      </Field>
    </Section>
  );
}

function ArtifactForm({ a }: { a: ArtifactType }) {
  const ed = (fn: (e: ArtifactType) => void, key?: string) => editEntity('artifact', a.name, fn, key);
  return (
    <Section title="Artifact type">
      <Field label="Format">
        <Segmented label="Format" value={a.format} onChange={(v) => ed((e) => (e.format = v))} options={(['markdown', 'json', 'code', 'diff', 'file', 'link'] as const).map((x) => ({ value: x, label: x }))} />
      </Field>
      <Field label="Lives at" hint="Repo-relative. {run} {step} {item} {attempt} are filled in at run time.">
        <TextInput mono value={a.path ?? ''} placeholder={`.work/runs/{run}/${a.name}.md`} onChange={(v) => ed((e) => setOpt(e, 'path', v || undefined), 'path')} />
      </Field>
      <Field label="Structure (template)" hint="The shape every producer writes. Optional, but without it each step invents its own.">
        <div className="fb-chiprow">
          {a.template ? null : (
            <Button small onClick={() => ed((e) => (e.template = skeletonOf(e)))}>
              Start from a skeleton
            </Button>
          )}
          <ImportButton onFiles={([f]) => f && ed((e) => (e.template = f.text))}>Import a file</ImportButton>
        </div>
        <TextArea mono rows={10} value={a.template ?? ''} placeholder="Optional: producers follow it" onChange={(v) => ed((e) => setOpt(e, 'template', v || undefined), 'tpl')} />
      </Field>
      <Field label="Items" hint="For a list a step runs once per item: a pattern each item line matches, e.g. ^- T[0-9]+:. Empty = every list line.">
        <TextInput mono value={a.items ?? ''} placeholder="every list line" onChange={(v) => ed((e) => setOpt(e, 'items', v || undefined), 'items')} />
      </Field>
      <Field label="Validated by">
        <ScriptPick value={a.validator} title="Which script validates it?" onPick={(n) => ed((e) => (e.validator = n))} onClear={() => ed((e) => delete e.validator)} />
      </Field>
    </Section>
  );
}

function ScriptForm({ s }: { s: ScriptDef }) {
  const ed = (fn: (e: ScriptDef) => void, key?: string) => editEntity('script', s.name, fn, key);
  return (
    <Section title="Script">
      <Field label="Runtime">
        <Segmented label="Runtime" value={s.runtime} onChange={(v) => ed((e) => (e.runtime = v))} options={(['bash', 'python3', 'node'] as const).map((x) => ({ value: x, label: x }))} />
      </Field>
      <DelegatedCallout s={s} onImport={(f) => ed((e) => ((e.body = f.text), (e.runtime = runtimeOf(f.name, f.text) ?? e.runtime)))} />
      <Field label="Body" hint={<>Exit code is its verdict. May use {'{{param}}'} for baked-in params. Ships as <code>{scriptTarget(s)}</code>.</>}>
        <div className="fb-chiprow">
          <ImportButton accept=".sh,.bash,.py,.js,.mjs,.cjs,text/*" onFiles={([f]) => f && ed((e) => ((e.body = f.text), (e.runtime = runtimeOf(f.name, f.text) ?? e.runtime)))}>
            Import a file
          </ImportButton>
        </div>
        <TextArea mono rows={16} value={s.body} onChange={(v) => ed((e) => (e.body = v), 'body')} />
      </Field>
    </Section>
  );
}
