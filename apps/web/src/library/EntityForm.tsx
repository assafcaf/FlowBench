/**
 * What a Library entity says, as sections of rows (design-system F8). Reading and editing use the
 * SAME sections, rows and label column: only each value cell swaps between the value as written
 * and its control. Fields that reference another entity show a picker; nothing is typed.
 */
import type { AgentDef, ArtifactType, Effort, RuleDef, ScriptDef, SkillDef, Slug, TargetId } from '@flowbench/schema';
import type { ReactNode } from 'react';
import { FROM_WORDS, TARGET_NAME, modelOn, targetsOf } from '../targets/targets';
import { editor, useEditor } from '../store/editor';
import { entityOf, removeEntity, usagesOf, type AnyEntity } from '../store/ops';
import { href } from '../store/route';
import { Chip, Token } from '../ui/Chip';
import { Button, EmptyState, Segmented, Stepper, TagInput, TextArea, TextInput } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';
import { Markdown } from '../ui/Markdown';
import { AddButton, ChipRow, RemovableChip } from '../inspector/common';
import { ENTITY, type EntityKind } from '../ui/types';
import { CLAUDE_TOOLS, CompiledAgentFile, CompiledFile, DelegatedCallout, FilesEditor, FilesView, ImportButton, ScriptPeek, modelWords, runtimeOf, scriptTarget, skeletonOf } from './content';

const TOOLS = CLAUDE_TOOLS;
const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'Stop', 'SubagentStop', 'UserPromptSubmit', 'SessionStart', 'Notification'];

export function editEntity<T extends AnyEntity>(kind: EntityKind, name: Slug, fn: (e: T) => void, key?: string) {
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

/* ───────── layout: one section and one row shape for both modes ───────── */

export function Sec({ title, actions, children, id }: { title: string; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="fb-card" id={id}>
      <div className="x-cardhead">
        <h3>{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** A label and its value; `help` is one line under an editable value. */
export function Row({ label, children, help }: { label: string; children: ReactNode; help?: ReactNode }) {
  return (
    <div className="fb-dl">
      <dt>{label}</dt>
      <dd>
        {children}
        {help ? <span className="x-help">{help}</span> : null}
      </dd>
    </div>
  );
}

const none = <span className="x-none">none</span>;
const tokens = (xs: string[] | undefined, tone?: 'allow' | 'ask' | 'deny') => (xs?.length ? <span className="fb-chiprow">{xs.map((x) => <Token key={x} {...(tone ? { tone } : {})}>{x}</Token>)}</span> : none);
const chips = (kind: EntityKind, xs: string[] | undefined) => (xs?.length ? <span className="fb-chiprow">{xs.map((x) => <Chip key={x} kind={kind} name={x} />)}</span> : none);

/** Opens the draft and focuses nothing: the page is already the form. */
const startEditing = () => editThen();

/* ───────── pick lists ───────── */

function PickList({ kind, owner, ownerKind, values, field }: { kind: 'skill' | 'rule' | 'agent'; owner: Slug; ownerKind: EntityKind; values: Slug[]; field: string }) {
  const set = (v: Slug[]) => editEntity(ownerKind, owner, (e: AnyEntity) => setOpt(e as unknown as Record<string, unknown>, field, v));
  const word = ENTITY[kind].word.toLowerCase();
  return (
    <ChipRow>
      {values.map((n) => (
        <RemovableChip key={n} kind={kind} name={n} onRemove={() => set(values.filter((x) => x !== n))} />
      ))}
      <AddButton onClick={() => editor().getState().pick({ kind, title: `Add a ${word}`, exclude: values, onPick: (n) => set([...values, n]) })}>Add {word}</AddButton>
    </ChipRow>
  );
}

function ScriptPick({ value, onPick, onClear, title }: { value: Slug | undefined; onPick: (n: Slug) => void; onClear: () => void; title: string }) {
  return (
    <ChipRow>
      {value ? <RemovableChip kind="script" name={value} onRemove={onClear} /> : <span className="x-none">none</span>}
      <AddButton onClick={() => editor().getState().pick({ kind: 'script', title, allowNew: true, onPick })}>{value ? 'Replace script' : 'Add script'}</AddButton>
    </ChipRow>
  );
}

/* ───────── agent ───────── */

/** An agent's own model on one target (models[target]); empty = use the target's model map. */
function setAgentModel(e: AgentDef, id: TargetId, v: string) {
  const m = { ...(e.models ?? {}) };
  if (v.trim()) m[id] = v.trim();
  else delete m[id];
  if (Object.keys(m).length) e.models = m;
  else delete e.models;
}

function AgentBody({ a, edit }: { a: AgentDef; edit: boolean }) {
  const n = a.name;
  const ed = (fn: (e: AgentDef) => void, key?: string) => editEntity('agent', n, fn, key);
  const doc = useEditor((s) => s.doc);
  const rules = doc.library.rules;
  const targets = targetsOf(doc);
  const multi = targets.length > 1 || targets[0]?.id !== 'claude';
  const model = a.model ?? 'inherit';
  const alias = ['inherit', 'sonnet', 'opus', 'haiku'].includes(model);
  const applying = rules.filter((r) => !a.rules?.includes(r.name) && (r.appliesTo === '*' || r.appliesTo.includes(a.name)));
  const own = (a.rules ?? []).map((x) => rules.find((r) => r.name === x) ?? { name: x, text: '', appliesTo: [] as Slug[] });
  const perms = (['allow', 'ask', 'deny'] as const).map((k) => ({ k, label: { allow: 'Allow', ask: 'Ask first', deny: 'Deny' }[k] }));
  return (
    <>
      <Sec title="Role prompt">
        {edit ? (
          <TextArea mono rows={10} value={a.system} placeholder="You are… (Markdown)" onChange={(v) => ed((e) => (e.system = v), 'system')} />
        ) : a.system.trim() ? (
          <Markdown text={a.system} />
        ) : (
          <EmptyState inline glyph={ENTITY.agent.glyph} glyphColor={ENTITY.agent.hue} action={<Button small onClick={startEditing}>Write the role prompt</Button>}>
            No role prompt yet: the agent only knows its task.
          </EmptyState>
        )}
      </Sec>
      <Sec title="Model">
        <Row label="Model">
          {edit ? (
            <>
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
              {!alias ? <TextInput mono value={model} ariaLabel="Model id" onChange={(v) => ed((e) => (e.model = v), 'model')} /> : null}
            </>
          ) : (
            <>
              <Token>{model}</Token> <span className="x-via">{modelWords(a.model)}</span>
            </>
          )}
        </Row>
        {multi
          ? targets.map((t) => {
              const r = modelOn(a, t);
              return (
                <Row key={t.id} label={`On ${TARGET_NAME[t.id]}`} help={edit ? `${r.model ? `Runs ${r.model}` : r.from === 'session' ? 'Inherits the session model' : "Runs the CLI's default"}: from ${FROM_WORDS[r.from]}.` : undefined}>
                  {edit ? (
                    <TextInput mono value={a.models?.[t.id] ?? ''} ariaLabel={`Model on ${TARGET_NAME[t.id]}`} placeholder={t.id === 'claude' ? 'same as Model' : 'from the target’s model map'} onChange={(v) => ed((e) => setAgentModel(e, t.id, v), `models/${t.id}`)} />
                  ) : (
                    <>
                      {r.model ? <Token>{r.model}</Token> : <span className="x-none">{r.from === 'session' ? 'inherit' : 'default'}</span>} <span className="x-via">from {FROM_WORDS[r.from]}</span>
                    </>
                  )}
                </Row>
              );
            })
          : null}
        <Row label="Effort">
          {edit ? (
            <Segmented<Effort | ''>
              small
              label="Effort"
              value={a.effort ?? ''}
              onChange={(v) => ed((e) => setOpt(e, 'effort', v || undefined))}
              options={[{ value: '', label: 'Default' }, ...(['low', 'medium', 'high', 'xhigh', 'max'] as const).map((x) => ({ value: x, label: x }))]}
            />
          ) : (
            (a.effort ?? <span className="x-none">default</span>)
          )}
        </Row>
        <Row label="Max turns">
          {edit ? (
            <Stepper ariaLabel="Max turns" min={1} max={500} value={a.limits?.maxTurns} placeholder="none" onChange={(v) => ed((e) => (v ? (e.limits = { maxTurns: v }) : delete e.limits))} />
          ) : (
            (a.limits?.maxTurns ?? none)
          )}
        </Row>
      </Sec>
      <Sec title="Can use">
        <Row label="Skills">{edit ? <PickList kind="skill" owner={n} ownerKind="agent" values={a.skills ?? []} field="skills" /> : chips('skill', a.skills)}</Row>
        <Row label="Rules">
          {edit ? (
            <PickList kind="rule" owner={n} ownerKind="agent" values={a.rules ?? []} field="rules" />
          ) : own.length || applying.length ? (
            <ul className="fb-rulelist">
              {[...own, ...applying].map((r) => (
                <li key={r.name}>
                  <Chip kind="rule" name={r.name} title={own.includes(r) ? undefined : `Rule ${r.name} · ${r.appliesTo === '*' ? 'applies to every agent' : 'applies to this agent'}`} />
                  <span className="x-text">{r.text || <span className="x-none">no text yet</span>}</span>
                </li>
              ))}
            </ul>
          ) : (
            none
          )}
        </Row>
        <Row label="Tools" help={edit ? 'Empty gives it every Claude Code tool. The compiler adds Agent, SendMessage and Bash when a step needs them.' : undefined}>
          {edit ? (
            <TagInput mono values={a.tools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'tools', v))} />
          ) : a.tools ? (
            tokens(a.tools)
          ) : (
            <span className="fb-stack">
              <span className="x-via">Every Claude Code tool (none listed, so it gets them all):</span>
              {tokens(CLAUDE_TOOLS.filter((t) => !a.disallowedTools?.includes(t)))}
            </span>
          )}
        </Row>
        {edit || a.disallowedTools?.length ? <Row label="Never use">{edit ? <TagInput mono values={a.disallowedTools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'disallowedTools', v))} /> : tokens(a.disallowedTools, 'deny')}</Row> : null}
        {!edit && !a.disallowedTools?.length && !perms.some(({ k }) => a.permissions?.[k]?.length) ? (
          <Row label="Permissions">
            <span className="x-none">no extra rules</span>
          </Row>
        ) : null}
        {perms.filter(({ k }) => edit || a.permissions?.[k]?.length).map(({ k, label }) => (
          <Row key={k} label={label} help={edit && k === 'allow' ? 'Rules such as Bash(git status). Merged into settings.json.' : undefined}>
            {edit ? (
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
            ) : (
              tokens(a.permissions?.[k], k)
            )}
          </Row>
        ))}
      </Sec>
      <Sec title="Bounds">
        <Row label="Workspace">
          {edit ? (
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
          ) : (
            ({ shared: 'Shared', worktree: 'Own worktree', readonly: 'Read-only' }[a.workspace ?? 'shared'] ?? a.workspace)
          )}
        </Row>
        <Row label="Memory">
          {edit ? (
            <Segmented label="Memory" value={a.memory ?? 'none'} onChange={(v) => ed((e) => setOpt(e, 'memory', v === 'none' ? undefined : v))} options={(['none', 'project', 'user', 'local'] as const).map((x) => ({ value: x, label: x }))} />
          ) : (
            (a.memory ?? none)
          )}
        </Row>
        <Row label="Hooks">
          {edit ? (
            <span className="fb-stack">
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
                    <Button small kind="ghost" onClick={() => editor().getState().pick({ kind: 'script', title: 'Which script runs on this hook?', onPick: (s) => ed((x) => (x.hooks![i]!.script = s)) })}>
                      Replace script
                    </Button>
                    <button type="button" className="fb-x" aria-label="Remove hook" onClick={() => ed((x) => setOpt(x, 'hooks', x.hooks!.filter((_, j) => j !== i)))}>
                      {ICON.close}
                    </button>
                  </li>
                ))}
              </ul>
              <ChipRow>
                <AddButton onClick={() => editor().getState().pick({ kind: 'script', title: 'Which script runs on the hook?', allowNew: true, onPick: (s) => ed((x) => (x.hooks = [...(x.hooks ?? []), { event: 'PreToolUse', script: s }])) })}>Add hook</AddButton>
              </ChipRow>
            </span>
          ) : a.hooks?.length ? (
            <span className="fb-stack">
              {a.hooks.map((h, i) => (
                <span key={i} className="fb-chiprow">
                  <Token>{h.event}</Token>
                  {h.matcher ? <Token>{h.matcher}</Token> : null}
                  <span aria-hidden>{ICON.arrow}</span>
                  <Chip kind="script" name={h.script} />
                </span>
              ))}
            </span>
          ) : (
            none
          )}
        </Row>
      </Sec>
      <FilesSec edit={edit} files={a.files} target={(f) => `.flowbench/files/${n}/${f.path}`} hint="Reference files the agent reads (checklists, examples). Its prompt is told where they are." onChange={(v) => ed((e) => setOpt(e, 'files', v))} />
      <CompiledAgentFile a={a} />
    </>
  );
}

function FilesSec({ edit, files, target, hint, onChange }: { edit: boolean; files: AgentDef['files']; target: Parameters<typeof FilesView>[0]['target']; hint: string; onChange: (v: NonNullable<AgentDef['files']>) => void }) {
  if (!edit && !files?.length) return null;
  return (
    <Sec title="Files">
      {edit ? (
        <>
          <p className="fb-note">{hint}</p>
          <FilesEditor files={files ?? []} target={target} onChange={onChange} />
        </>
      ) : (
        <FilesView files={files} target={target} />
      )}
    </Sec>
  );
}

/* ───────── skill ───────── */

function SkillBody({ s, edit }: { s: SkillDef; edit: boolean }) {
  const ed = (fn: (e: SkillDef) => void, key?: string) => editEntity('skill', s.name, fn, key);
  const doc = useEditor((st) => st.doc);
  const dir = `${doc.harness.namespace ?? ''}${s.name}`;
  const importMd = ([f]: Array<{ text: string }>) => f && editThen(() => ed((e) => (e.instructions = f.text.replace(/^---\n[\s\S]*?\n---\n+/, ''))));
  return (
    <>
      <Sec title="SKILL.md" actions={edit ? <ImportButton accept=".md,text/*" onFiles={importMd}>Import a file</ImportButton> : undefined}>
        {edit ? (
          <TextArea mono rows={12} value={s.instructions} onChange={(v) => ed((e) => (e.instructions = v), 'instr')} />
        ) : s.instructions.trim() ? (
          <Markdown text={s.instructions} />
        ) : (
          <EmptyState inline glyph={ENTITY.skill.glyph} glyphColor={ENTITY.skill.hue} action={<ImportButton accept=".md,text/*" onFiles={importMd}>Import a SKILL.md</ImportButton>}>
            No instructions yet.
          </EmptyState>
        )}
      </Sec>
      <Sec title="How it runs">
        <Row label="Invoked by">
          {edit ? (
            <Segmented
              label="Invoked by"
              value={s.invocation ?? 'both'}
              onChange={(v) => ed((e) => setOpt(e, 'invocation', v === 'both' ? undefined : v))}
              options={[
                { value: 'both', label: 'Agent or you' },
                { value: 'auto', label: 'Agent only' },
                { value: 'manual', label: 'You only' },
              ]}
            />
          ) : (
            { auto: 'The agent only', manual: 'You only (slash command)', both: 'The agent or you' }[s.invocation ?? 'both']
          )}
        </Row>
        <Row label="Runs">
          {edit ? (
            <Segmented
              label="Runs"
              value={s.context ?? 'inline'}
              onChange={(v) => ed((e) => setOpt(e, 'context', v === 'inline' ? undefined : v))}
              options={[
                { value: 'inline', label: 'In the conversation' },
                { value: 'fork', label: 'In its own context' },
              ]}
            />
          ) : s.context === 'fork' ? (
            'In its own context'
          ) : (
            'In the conversation'
          )}
        </Row>
        <Row label="Tools">{edit ? <TagInput mono values={s.allowedTools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'allowedTools', v))} /> : tokens(s.allowedTools)}</Row>
      </Sec>
      <FilesSec edit={edit} files={s.files} target={(f) => `.claude/skills/${dir}/${f.path}`} hint="Scripts, templates and references next to SKILL.md; the skill can point at them by relative path." onChange={(v) => ed((e) => setOpt(e, 'files', v))} />
      <CompiledFile doc={doc} path={`payload/claude/skills/${dir}/SKILL.md`} title="The SKILL.md Claude Code reads" />
    </>
  );
}

/* ───────── rule ───────── */

function RuleBody({ r, edit }: { r: RuleDef; edit: boolean }) {
  const ed = (fn: (e: RuleDef) => void, key?: string) => editEntity('rule', r.name, fn, key);
  return (
    <Sec title="Rule">
      <Row label="Says">{edit ? <TextArea rows={3} value={r.text} onChange={(v) => ed((e) => (e.text = v), 'text')} /> : <p className="fb-quote">{r.text || <span className="x-none">no text yet</span>}</p>}</Row>
      <Row label="Applies to">
        {edit ? (
          <span className="fb-stack">
            <Segmented
              label="Applies to"
              value={r.appliesTo === '*' ? 'all' : 'some'}
              onChange={(v) => ed((e) => (e.appliesTo = v === 'all' ? '*' : []))}
              options={[
                { value: 'all', label: 'Every agent' },
                { value: 'some', label: 'Some agents' },
              ]}
            />
            {r.appliesTo !== '*' ? <PickList kind="agent" owner={r.name} ownerKind="rule" values={r.appliesTo} field="appliesTo" /> : null}
          </span>
        ) : r.appliesTo === '*' ? (
          'Every agent'
        ) : (
          chips('agent', r.appliesTo)
        )}
      </Row>
      <Row label="Checked by" help={edit ? 'A script the agent runs before it reports; exit 0 keeps the work.' : undefined}>
        {edit ? (
          <ScriptPick value={r.check} title="Which script checks this rule?" onPick={(n) => ed((e) => (e.check = n))} onClear={() => ed((e) => delete e.check)} />
        ) : r.check ? (
          <ScriptPeek name={r.check} label="Script" />
        ) : (
          <span className="x-none">words only</span>
        )}
      </Row>
    </Sec>
  );
}

/* ───────── artifact type ───────── */

function ArtifactBody({ a, edit }: { a: ArtifactType; edit: boolean }) {
  const ed = (fn: (e: ArtifactType) => void, key?: string) => editEntity('artifact', a.name, fn, key);
  const skeleton = () => editThen(() => ed((e) => (e.template = skeletonOf(e))));
  return (
    <>
      <Sec
        title="Structure"
        actions={
          edit ? (
            <span className="fb-chiprow">
              {a.template ? null : (
                <Button small onClick={skeleton}>
                  Start from a skeleton
                </Button>
              )}
              <ImportButton onFiles={([f]) => f && ed((e) => (e.template = f.text))}>Import a file</ImportButton>
            </span>
          ) : undefined
        }
      >
        {edit ? (
          <TextArea mono rows={10} value={a.template ?? ''} placeholder="Optional: the shape every producer writes" onChange={(v) => ed((e) => setOpt(e, 'template', v || undefined), 'tpl')} />
        ) : a.template ? (
          a.format === 'markdown' ? (
            <div className="fb-tpl">
              <Markdown text={a.template} />
            </div>
          ) : (
            <pre className="fb-pre">{a.template}</pre>
          )
        ) : (
          <EmptyState inline glyph={ENTITY.artifact.glyph} glyphColor={ENTITY.artifact.hue} action={<Button small onClick={skeleton}>Start from a skeleton</Button>}>
            No template: each producer writes whatever its step asks.
          </EmptyState>
        )}
        {a.template && !edit ? (
          <p className="fb-note">
            Producers follow it; it ships as <code>.flowbench/artifacts/{a.name}.md</code>.
          </p>
        ) : null}
      </Sec>
      <Sec title="Format and place">
        <Row label="Format">{edit ? <Segmented label="Format" value={a.format} onChange={(v) => ed((e) => (e.format = v))} options={(['markdown', 'json', 'code', 'diff', 'file', 'link'] as const).map((x) => ({ value: x, label: x }))} /> : a.format}</Row>
        <Row label="Lives at" help={edit ? 'Repo-relative. {run} {step} {item} {attempt} are filled in at run time.' : undefined}>
          {edit ? (
            <TextInput mono value={a.path ?? ''} ariaLabel="Lives at" placeholder={`.work/runs/{run}/${a.name}.md`} onChange={(v) => ed((e) => setOpt(e, 'path', v || undefined), 'path')} />
          ) : (
            <>
              <code>{a.path ?? `.work/runs/{run}/${a.name}.${a.format === 'json' ? 'json' : 'md'}`}</code>
              {a.path ? null : <span className="x-none"> (default)</span>}
            </>
          )}
        </Row>
        <Row label="Items" help={edit ? 'For a list a step runs once per item: the pattern each item line matches, e.g. ^- T[0-9]+:' : undefined}>
          {edit ? <TextInput mono value={a.items ?? ''} ariaLabel="Items" placeholder="every list line" onChange={(v) => ed((e) => setOpt(e, 'items', v || undefined), 'items')} /> : a.items ? <code>{a.items}</code> : <span className="x-none">every list line</span>}
        </Row>
        <Row label="Validated by">
          {edit ? (
            <ScriptPick value={a.validator} title="Which script validates it?" onPick={(n) => ed((e) => (e.validator = n))} onClear={() => ed((e) => delete e.validator)} />
          ) : a.validator ? (
            <ScriptPeek name={a.validator} label="Script" />
          ) : (
            none
          )}
        </Row>
      </Sec>
    </>
  );
}

/* ───────── script ───────── */

function ScriptBody({ s, edit }: { s: ScriptDef; edit: boolean }) {
  const ed = (fn: (e: ScriptDef) => void, key?: string) => editEntity('script', s.name, fn, key);
  const take = (f: { name: string; text: string }) => editThen(() => ed((e) => ((e.body = f.text), (e.runtime = runtimeOf(f.name, f.text) ?? e.runtime))));
  return (
    <Sec title="Script" actions={edit ? <ImportButton accept=".sh,.bash,.py,.js,.mjs,.cjs,text/*" onFiles={([f]) => f && take(f)}>Import a file</ImportButton> : undefined}>
      <DelegatedCallout s={s} onImport={take} />
      <Row label="Runtime">{edit ? <Segmented label="Runtime" value={s.runtime} onChange={(v) => ed((e) => (e.runtime = v))} options={(['bash', 'python3', 'node'] as const).map((x) => ({ value: x, label: x }))} /> : s.runtime}</Row>
      <Row label="Lands at">
        <code>{scriptTarget(s)}</code>
      </Row>
      <Row label="Body" help={edit ? <>Its exit code is its verdict. May use {'{{param}}'} for baked-in parameters.</> : undefined}>
        {edit ? <TextArea mono rows={16} value={s.body} onChange={(v) => ed((e) => (e.body = v), 'body')} /> : <pre className="fb-pre">{s.body || '(empty)'}</pre>}
      </Row>
    </Sec>
  );
}

/* ───────── the entity ───────── */

/** The sections of an entity, read or edited in place. */
export function EntityBody({ kind, e, edit }: { kind: EntityKind; e: AnyEntity; edit: boolean }) {
  switch (kind) {
    case 'agent':
      return <AgentBody a={e as AgentDef} edit={edit} />;
    case 'skill':
      return <SkillBody s={e as SkillDef} edit={edit} />;
    case 'rule':
      return <RuleBody r={e as RuleDef} edit={edit} />;
    case 'artifact':
      return <ArtifactBody a={e as ArtifactType} edit={edit} />;
    case 'script':
      return <ScriptBody s={e as ScriptDef} edit={edit} />;
  }
}

/** Kept for callers of the old form: the same sections, in edit mode, plus Delete. */
export function EntityForm({ kind, entity }: { kind: EntityKind; entity: AnyEntity }) {
  return (
    <div className="fb-form">
      <EntityBody kind={kind} e={entity} edit />
      <DeleteEntity kind={kind} name={entity.name} />
    </div>
  );
}

export function DeleteEntity({ kind, name }: { kind: EntityKind; name: Slug }) {
  const st = editor().getState();
  const uses = usagesOf(st.doc, kind, name).length;
  return (
    <div className="x-danger">
      <Button
        kind="danger"
        small
        onClick={() => {
          st.edit((d) => removeEntity(d, kind, name));
          location.hash = href({ screen: 'library', tab: kind });
          st.toast(`Deleted ${name}${uses ? `; ${uses} block${uses > 1 ? 's' : ''} now point at nothing` : ''}`, true);
        }}
      >
        Delete {ENTITY[kind].word.toLowerCase()}
      </Button>
      {uses ? <span className="fb-note">Used in {uses} block{uses > 1 ? 's' : ''}: deleting it shows them as problems.</span> : null}
    </div>
  );
}
