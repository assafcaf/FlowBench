/**
 * What a Library entity is (round 3): a two-column definition list (label / value) above its
 * content as a document (role prompt, SKILL.md, rule text, template, code). Reading shows only the
 * values that are set; defaults and empties are left out (Notion, Linear, Contacts hide empty
 * properties). Editing keeps every row in the same place and swaps each value for its control.
 * Fields that reference another entity are picked, never typed.
 */
import { setLimit } from '../store/limits';
import { TARGET_IDS, type AgentDef, type ArtifactType, type Effort, type PluginDef, type RuleDef, type ScriptDef, type SkillDef, type Slug, type TargetId, type WorkflowFile } from '@flowbench/schema';
import { harnessOfAgent, isTargetId } from '@flowbench/core';
import { useState, type ReactNode } from 'react';
import { FROM_WORDS, TARGET_NAME, modelOn, targetsOf } from '../targets/targets';
import { editor, useEditor } from '../store/editor';
import { entityOf, removeEntity, usagesOf, type AnyEntity } from '../store/ops';
import { href } from '../store/route';
import { Chip, Token } from '../ui/Chip';
import { Button, EmptyState, Segmented, Stepper, TagInput, TextInput } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { AddButton, ChipRow, RemovableChip } from '../inspector/common';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';
import { PluginBody } from './plugins';
import { CLAUDE_TOOLS, DEFAULT_MODEL, CodeView, CompiledBody, DelegatedCallout, DocPanel, FilesEditor, FilesView, ImportButton, runtimeOf, scriptTarget, skeletonOf, useCompiled } from './content';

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

/* ───────── shared shapes ───────── */

/** A page section: a heading and its content, no box. */
export function ESec({ title, count, actions, children, id }: { title: string; count?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="fb-esec" id={id} aria-label={title}>
      <div className="x-sh">
        <h2>{title}</h2>
        {count !== undefined ? <span className="x-n">{count}</span> : null}
        {actions ? <span className="x-acts">{actions}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** A document's text, edited where it is read: no box, the reading font (code keeps mono), and a
 *  name for assistive tech (the section heading is not a label). */
function DocText({ value, onChange, label, placeholder, code, rows = 8 }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string; code?: boolean; rows?: number }) {
  return <textarea className={`x-doctext${code ? ' is-code' : ''}`} aria-label={label} rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

/** The definition list: label / value rows. */
function Defs({ children, label }: { children: ReactNode; label: string }) {
  return (
    <dl className="fb-defs" aria-label={label}>
      {children}
    </dl>
  );
}

/** One row; `show` false leaves it out (a default or empty value on the read view). */
function Def({ label, children, show = true }: { label: string; children: ReactNode; show?: boolean | undefined }) {
  if (!show) return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const none = <span className="x-none">none</span>;
const tokens = (xs: string[] | undefined, tone?: 'allow' | 'ask' | 'deny') => (xs?.length ? xs.map((x) => <Token key={x} {...(tone ? { tone } : {})}>{x}</Token>) : none);
/** Linked chips; a name the Library does not have shows as missing. */
function Chips({ kind, xs }: { kind: EntityKind; xs: string[] | undefined }) {
  const lib = useEditor((s) => s.doc.library);
  if (!xs?.length) return none;
  const have = new Set(entitiesOfKind(lib, kind));
  return (
    <>
      {xs.map((x) => (
        <Chip key={x} kind={kind} name={x} missing={!have.has(x)} />
      ))}
    </>
  );
}
const entitiesOfKind = (lib: WorkflowFile['library'], kind: EntityKind): string[] => (lib[COLLECTION[kind]] ?? []).map((e: { name: string }) => e.name);
const chips = (kind: EntityKind, xs: string[] | undefined) => <Chips kind={kind} xs={xs} />;

/** A select used as a picker (narrow places where a segmented control does not fit). */
function Pick<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; label: string }) {
  return (
    <select className="fb-input" value={value} aria-label={label} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/* ───────── pick lists ───────── */

function PickList({ kind, owner, ownerKind, values, field }: { kind: 'skill' | 'rule' | 'agent' | 'plugin'; owner: Slug; ownerKind: EntityKind; values: Slug[]; field: string }) {
  const set = (v: Slug[]) => editEntity(ownerKind, owner, (e: AnyEntity) => setOpt(e as unknown as Record<string, unknown>, field, v));
  const word = ENTITY[kind].word.toLowerCase();
  const lib = useEditor((s) => s.doc.library);
  const have = new Set(entitiesOfKind(lib, kind));
  return (
    <ChipRow>
      {values.map((n) => (
        <RemovableChip key={n} kind={kind} name={n} missing={!have.has(n)} onRemove={() => set(values.filter((x) => x !== n))} />
      ))}
      <AddButton onClick={() => editor().getState().pick({ kind, title: `Add a ${word}`, exclude: values, onPick: (n) => set([...values, n]) })}>Add {word}</AddButton>
    </ChipRow>
  );
}

function ScriptPick({ value, onPick, onClear, title }: { value: Slug | undefined; onPick: (n: Slug) => void; onClear: () => void; title: string }) {
  return (
    <ChipRow>
      {value ? <RemovableChip kind="script" name={value} onRemove={onClear} /> : null}
      <AddButton onClick={() => editor().getState().pick({ kind: 'script', title, allowNew: true, onPick })}>{value ? 'Replace script' : 'Add script'}</AddButton>
    </ChipRow>
  );
}

/* ───────── agent: the composition card ───────── */

/** An agent's own model on one target (models[target]); empty = use the target's model map. */
function setAgentModel(e: AgentDef, id: TargetId, v: string) {
  const m = { ...(e.models ?? {}) };
  if (v.trim()) m[id] = v.trim();
  else delete m[id];
  if (Object.keys(m).length) e.models = m;
  else delete e.models;
}

/** What an agent with no model of its own runs on (authoring #23): never a pinned model. */

const WORKSPACE = { shared: 'Shared', worktree: 'Own worktree', readonly: 'Read-only' } as const;

function AgentDefs({ a, edit, more, showMore }: { a: AgentDef; edit: boolean; more: boolean; showMore: () => void }) {
  const n = a.name;
  const ed = (fn: (e: AgentDef) => void, key?: string) => editEntity('agent', n, fn, key);
  const doc = useEditor((s) => s.doc);
  const targets = targetsOf(doc);
  const multi = targets.length > 1 || targets[0]?.id !== 'claude';
  // ADR-0043: the harness this agent runs on, its own or the workflow's first target
  const runsOn = harnessOfAgent(doc, a);
  const defaultHarness = targetsOf({ ...doc, library: { ...doc.library, agents: [] } })[0]?.id ?? 'claude';
  const model = a.model ?? 'inherit';
  const alias = ['inherit', 'sonnet', 'opus', 'haiku'].includes(model);
  const applying = doc.library.rules.filter((r) => !a.rules?.includes(r.name) && (r.appliesTo === '*' || r.appliesTo.includes(a.name)));
  const permWord = { allow: 'Allow', ask: 'Ask first', deny: 'Deny' } as const;
  // Optional groups that are empty stay folded while editing too, so the page keeps its view
  // layout; one quiet "Show every setting" opens them (round 4, visual F4).
  const opt = (has: boolean) => has || (edit && more);
  const folded = edit && !more && !(a.disallowedTools?.length && a.permissions?.allow?.length && a.permissions?.ask?.length && a.permissions?.deny?.length && a.hooks?.length && a.workspace && a.memory && a.effort && a.limits?.maxTurns && a.limits.maxTokens && a.files?.length);
  return (
    <Defs label={`What ${n} is`}>
      <Def label="Runs on">
        {edit ? (
          <Pick<TargetId | ''>
            label="Runs on"
            value={isTargetId(a.harness ?? '') ? (a.harness as TargetId) : ''}
            onChange={(v) => ed((e) => setOpt(e, 'harness', v || undefined))}
            options={[{ value: '', label: `The workflow's default (${TARGET_NAME[defaultHarness]})` }, ...TARGET_IDS.map((x) => ({ value: x, label: TARGET_NAME[x] }))]}
          />
        ) : (
          <span title={a.harness === undefined ? 'The workflow\'s first target' : undefined}>{isTargetId(runsOn) ? TARGET_NAME[runsOn] : runsOn}</span>
        )}
      </Def>
      <Def label="Model">
        {edit ? (
          <span className="x-line">
            <Pick
              label="Model"
              value={alias ? model : 'custom'}
              onChange={(v) => ed((e) => (v === 'custom' ? (e.model = 'claude-') : v === 'inherit' ? delete e.model : (e.model = v)))}
              options={[
                { value: 'inherit', label: DEFAULT_MODEL },
                { value: 'sonnet', label: 'Sonnet' },
                { value: 'opus', label: 'Opus' },
                { value: 'haiku', label: 'Haiku' },
                { value: 'custom', label: 'A model id' },
              ]}
            />
            {!alias ? <TextInput mono value={model} ariaLabel="Model id" onChange={(v) => ed((e) => (e.model = v), 'model')} /> : null}
          </span>
        ) : (
          a.model === undefined || a.model === 'inherit' ? <span>{DEFAULT_MODEL}</span> : <code>{model}</code>
        )}
        {multi
          ? targets.map((t) => {
              const r = modelOn(a, t);
              return edit ? (
                <TextInput key={t.id} mono value={a.models?.[t.id] ?? ''} ariaLabel={`Model on ${TARGET_NAME[t.id]}`} hint={`On ${TARGET_NAME[t.id]}. Empty: ${t.id === 'claude' ? 'the model above' : 'the model above, through its model map'}.`} onChange={(v) => ed((e) => setAgentModel(e, t.id, v), `models/${t.id}`)} />
              ) : (
                <span key={t.id} className="x-sub" title={`From ${FROM_WORDS[r.from]}`}>
                  {TARGET_NAME[t.id]}: {r.model === undefined || r.model === 'inherit' ? (r.from === 'session' ? DEFAULT_MODEL : 'default') : r.model}
                </span>
              );
            })
          : null}
      </Def>
      <Def label="Plugins" show={edit || !!a.plugins?.length}>
        {edit ? <PickList kind="plugin" owner={n} ownerKind="agent" values={a.plugins ?? []} field="plugins" /> : chips('plugin', a.plugins)}
      </Def>
      <Def label="Skills" show={edit || !!a.skills?.length}>
        {edit ? <PickList kind="skill" owner={n} ownerKind="agent" values={a.skills ?? []} field="skills" /> : chips('skill', a.skills)}
      </Def>
      <Def label="Rules" show={edit || !!a.rules?.length || !!applying.length}>
        {edit ? <PickList kind="rule" owner={n} ownerKind="agent" values={a.rules ?? []} field="rules" /> : a.rules?.length ? chips('rule', a.rules) : null}
        {applying.length ? (
          <span className="x-line">
            {applying.map((r) => (
              <Chip key={r.name} kind="rule" name={r.name} />
            ))}
            <span className="x-sub">{applying.some((r) => r.appliesTo === '*') ? 'applies to every agent' : 'applies to it'}</span>
          </span>
        ) : null}
      </Def>
      <Def label="Tools" show={edit || !!a.tools}>
        {edit ? <TagInput mono values={a.tools ?? []} suggestions={TOOLS} hint="Empty: every tool." onChange={(v) => ed((e) => setOpt(e, 'tools', v))} /> : tokens(a.tools)}
      </Def>
      <Def label="Never use" show={opt(!!a.disallowedTools?.length)}>
        {edit ? <TagInput mono values={a.disallowedTools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'disallowedTools', v))} /> : tokens(a.disallowedTools, 'deny')}
      </Def>
      {(['allow', 'ask', 'deny'] as const).map((k) => (
        <Def key={k} label={permWord[k]} show={opt(!!a.permissions?.[k]?.length)}>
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
        </Def>
      ))}
      <Def label="Hooks" show={opt(!!a.hooks?.length)}>
        {(a.hooks ?? []).map((h, i) =>
          edit ? (
            <span key={i} className="x-line">
              <select className="fb-input" style={{ width: 'auto' }} value={h.event} onChange={(e) => ed((x) => (x.hooks![i]!.event = e.target.value))} aria-label="Hook event">
                {[...new Set([h.event, ...HOOK_EVENTS])].map((ev) => (
                  <option key={ev}>{ev}</option>
                ))}
              </select>
              <RemovableChip kind="script" name={h.script} onRemove={() => ed((x) => setOpt(x, 'hooks', x.hooks!.filter((_, j) => j !== i)))} />
              <TextInput mono value={h.matcher ?? ''} hint="Empty: any tool." ariaLabel="Tool matcher" onChange={(v) => ed((x) => setOpt(x.hooks![i]!, 'matcher', v || undefined), `hook${i}`)} />
            </span>
          ) : (
            <span key={i} className="x-line">
              <Token>{h.event}</Token>
              {h.matcher ? <Token>{h.matcher}</Token> : null}
              <Icon name="arrow" size={14} />
              <Chip kind="script" name={h.script} />
            </span>
          ),
        )}
        {edit ? (
          <ChipRow>
            <AddButton onClick={() => editor().getState().pick({ kind: 'script', title: 'Which script runs on the hook?', allowNew: true, onPick: (s) => ed((x) => (x.hooks = [...(x.hooks ?? []), { event: 'PreToolUse', script: s }])) })}>Add hook</AddButton>
          </ChipRow>
        ) : null}
      </Def>
      <Def label="Workspace" show={opt(!!a.workspace && a.workspace !== 'shared')}>
        {edit ? (
          <Pick label="Workspace" value={a.workspace ?? 'shared'} onChange={(v) => ed((e) => setOpt(e, 'workspace', v === 'shared' ? undefined : v))} options={Object.entries(WORKSPACE).map(([value, label]) => ({ value: value as keyof typeof WORKSPACE, label }))} />
        ) : (
          (WORKSPACE[a.workspace as keyof typeof WORKSPACE] ?? a.workspace)
        )}
      </Def>
      <Def label="Memory" show={opt(!!a.memory)}>
        {edit ? <Pick label="Memory" value={a.memory ?? 'none'} onChange={(v) => ed((e) => setOpt(e, 'memory', v === 'none' ? undefined : v))} options={(['none', 'project', 'user', 'local'] as const).map((x) => ({ value: x, label: x === 'none' ? 'None' : `${x[0]!.toUpperCase()}${x.slice(1)}` }))} /> : a.memory}
      </Def>
      <Def label="Effort" show={opt(!!a.effort)}>
        {edit ? <Pick<Effort | ''> label="Effort" value={a.effort ?? ''} onChange={(v) => ed((e) => setOpt(e, 'effort', v || undefined))} options={[{ value: '', label: 'Default' }, ...(['low', 'medium', 'high', 'xhigh', 'max'] as const).map((x) => ({ value: x, label: x }))]} /> : a.effort}
      </Def>
      <Def label="Max turns" show={opt(!!a.limits?.maxTurns)}>
        {edit ? <Stepper ariaLabel="Max turns" min={1} max={500} value={a.limits?.maxTurns} hint="Empty: no limit." onChange={(v) => ed((e) => setLimit(e, 'maxTurns', v))} /> : a.limits?.maxTurns}
      </Def>
      <Def label="Token limit" show={opt(!!a.limits?.maxTokens)}>
        {edit ? <Stepper ariaLabel="Token limit" min={1_000} max={100_000_000} value={a.limits?.maxTokens} hint="What one try of a step may spend. Past it, the step stops and asks you. Empty: no limit." onChange={(v) => ed((e) => setLimit(e, 'maxTokens', v))} /> : a.limits?.maxTokens?.toLocaleString('en-US')}
      </Def>
      {folded ? (
        <Def label="">
          <AddButton onClick={showMore}>Show every setting</AddButton>
        </Def>
      ) : null}
    </Defs>
  );
}

/** The role prompt as a document, with the compiled agent file one click away. */
function RolePrompt({ a, edit }: { a: AgentDef; edit: boolean }) {
  const doc = useEditor((s) => s.doc);
  const [view, setView] = useState('prompt');
  const path = `payload/claude/agents/${doc.harness.namespace ?? ''}${a.name}.md`;
  const target = useCompiled(path).target;
  const showFile = view === 'file';
  return (
    <DocPanel
      id="role-prompt"
      title="Role prompt"
      path={showFile ? target : undefined}
      code={showFile}
      views={{
        value: view,
        onChange: setView,
        options: [
          { value: 'prompt', label: 'As written' },
          { value: 'file', label: 'Agent file' },
        ],
      }}
    >
      {showFile ? (
        <CompiledBody path={path} />
      ) : edit ? (
        <DocText label="Role prompt" value={a.system} placeholder="You are… (Markdown)" onChange={(v) => editEntity<AgentDef>('agent', a.name, (e) => (e.system = v), 'system')} />
      ) : a.system.trim() ? (
        <div className="x-prose">
          <Markdown text={a.system} />
        </div>
      ) : (
        <EmptyState inline glyph={<TypeIcon kind={{ entity: 'agent' }} />} action={<Button small onClick={() => editThen()}>Write the role prompt</Button>}>
          No role prompt yet: the agent only knows its task.
        </EmptyState>
      )}
    </DocPanel>
  );
}

function FilesSec({ edit, files, target, onChange, more = true }: { edit: boolean; files: AgentDef['files']; target: Parameters<typeof FilesView>[0]['target']; onChange: (v: NonNullable<AgentDef['files']>) => void; more?: boolean }) {
  if (!files?.length && !(edit && more)) return null;
  return (
    <ESec title="Files it carries" count={files?.length || undefined}>
      {edit ? (
        <FilesEditor files={files ?? []} target={target} onChange={onChange} />
      ) : (
        <FilesView files={files} target={target} />
      )}
    </ESec>
  );
}

function AgentBody({ a, edit }: { a: AgentDef; edit: boolean }) {
  const [more, setMore] = useState(false);
  return (
    <>
      <RolePrompt a={a} edit={edit} />
      <AgentDefs a={a} edit={edit} more={more} showMore={() => setMore(true)} />
      <FilesSec edit={edit} more={more} files={a.files} target={(f) => `.flowbench/files/${a.name}/${f.path}`} onChange={(v) => editEntity<AgentDef>('agent', a.name, (e) => setOpt(e, 'files', v))} />
    </>
  );
}

/* ───────── skill ───────── */

function SkillBody({ s, edit }: { s: SkillDef; edit: boolean }) {
  const ed = (fn: (e: SkillDef) => void, key?: string) => editEntity('skill', s.name, fn, key);
  const doc = useEditor((st) => st.doc);
  const [view, setView] = useState('md');
  const dir = `${doc.harness.namespace ?? ''}${s.name}`;
  const path = `payload/claude/skills/${dir}/SKILL.md`;
  const target = useCompiled(path).target;
  const importMd = ([f]: Array<{ text: string }>) => f && editThen(() => ed((e) => (e.instructions = f.text.replace(/^---\n[\s\S]*?\n---\n+/, ''))));
  const showFile = view === 'file';
  return (
    <>
      <Defs label="How it runs">
        <Def label="Invoked by">
          {edit ? (
            <Segmented
              small
              label="Invoked by"
              value={s.invocation ?? 'both'}
              onChange={(v) => ed((e) => setOpt(e, 'invocation', v === 'both' ? undefined : v))}
              options={[
                { value: 'both', label: 'Agent or you' },
                { value: 'auto', label: 'Agent' },
                { value: 'manual', label: 'You' },
              ]}
            />
          ) : (
            { auto: 'The agent only', manual: 'You only (slash command)', both: 'The agent or you' }[s.invocation ?? 'both']
          )}
        </Def>
        <Def label="Runs">
          {edit ? (
            <Segmented
              small
              label="Runs"
              value={s.context ?? 'inline'}
              onChange={(v) => ed((e) => setOpt(e, 'context', v === 'inline' ? undefined : v))}
              options={[
                { value: 'inline', label: 'In the conversation' },
                { value: 'fork', label: 'Own context' },
              ]}
            />
          ) : s.context === 'fork' ? (
            'In its own context'
          ) : (
            'In the conversation'
          )}
        </Def>
        <Def label="Tools it may use" show={edit || !!s.allowedTools?.length}>
          {edit ? <TagInput mono values={s.allowedTools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'allowedTools', v))} /> : tokens(s.allowedTools)}
        </Def>
      </Defs>
      <DocPanel
        title="SKILL.md"
        path={showFile ? target : undefined}
        code={showFile}
        actions={edit && !showFile ? <ImportButton accept=".md,text/*" onFiles={importMd}>Import a file</ImportButton> : undefined}
        views={{
          value: view,
          onChange: setView,
          options: [
            { value: 'md', label: 'As written' },
            { value: 'file', label: 'Compiled' },
          ],
        }}
      >
        {showFile ? (
          <CompiledBody path={path} />
        ) : edit ? (
          <DocText label="Instructions" value={s.instructions} onChange={(v) => ed((e) => (e.instructions = v), 'instr')} />
        ) : s.instructions.trim() ? (
          <div className="x-prose">
            <Markdown text={s.instructions} />
          </div>
        ) : (
          <EmptyState inline glyph={<TypeIcon kind={{ entity: 'skill' }} />} action={<ImportButton accept=".md,text/*" onFiles={importMd}>Import a SKILL.md</ImportButton>}>
            No instructions yet.
          </EmptyState>
        )}
      </DocPanel>
      <FilesSec edit={edit} files={s.files} target={(f) => `.claude/skills/${dir}/${f.path}`} onChange={(v) => ed((e) => setOpt(e, 'files', v))} />
    </>
  );
}

/* ───────── rule ───────── */

function RuleBody({ r, edit }: { r: RuleDef; edit: boolean }) {
  const ed = (fn: (e: RuleDef) => void, key?: string) => editEntity('rule', r.name, fn, key);
  const check = useEditor((s) => (r.check ? s.doc.library.scripts.find((x) => x.name === r.check) : undefined));
  return (
    <>
      <Defs label="Where it applies">
        <Def label="Applies to">
          {edit ? (
            <>
              <Segmented
                small
                label="Applies to"
                value={r.appliesTo === '*' ? 'all' : 'some'}
                onChange={(v) => ed((e) => (e.appliesTo = v === 'all' ? '*' : []))}
                options={[
                  { value: 'all', label: 'Every agent' },
                  { value: 'some', label: 'Some agents' },
                ]}
              />
              {r.appliesTo !== '*' ? <PickList kind="agent" owner={r.name} ownerKind="rule" values={r.appliesTo} field="appliesTo" /> : null}
            </>
          ) : r.appliesTo === '*' ? (
            'Every agent'
          ) : r.appliesTo.length ? (
            chips('agent', r.appliesTo)
          ) : (
            'Agents that list it'
          )}
        </Def>
        <Def label="Checked by" show={edit || !!r.check}>
          {edit ? <ScriptPick value={r.check} title="Which script checks this rule?" onPick={(n) => ed((e) => (e.check = n))} onClear={() => ed((e) => delete e.check)} /> : r.check ? <Chip kind="script" name={r.check} /> : null}
        </Def>
      </Defs>
      <DocPanel title="What it says">
        {edit ? <DocText label="Rule text" rows={3} value={r.text} placeholder="One rule, in plain words" onChange={(v) => ed((e) => (e.text = v), 'text')} /> : <p className="x-quote">{r.text || <span className="x-none">No text yet.</span>}</p>}
      </DocPanel>
      {check && !edit ? (
        <DocPanel title="The check" path={scriptTarget(check)} code>
          <CodeView text={check.body} />
        </DocPanel>
      ) : null}
    </>
  );
}

/* ───────── artifact type ───────── */

const FORMATS = ['markdown', 'json', 'code', 'diff', 'file', 'link'] as const;

function ArtifactBody({ a, edit }: { a: ArtifactType; edit: boolean }) {
  const ed = (fn: (e: ArtifactType) => void, key?: string) => editEntity('artifact', a.name, fn, key);
  const skeleton = () => editThen(() => ed((e) => (e.template = skeletonOf(e))));
  const defPath = `.work/runs/{run}/${a.name}.${a.format === 'json' ? 'json' : 'md'}`;
  return (
    <>
      <Defs label="What it is">
        <Def label="Format">{edit ? <Pick label="Format" value={a.format} onChange={(v) => ed((e) => (e.format = v))} options={FORMATS.map((x) => ({ value: x, label: x }))} /> : a.format}</Def>
        <Def label="Lives at">{edit ? <TextInput mono value={a.path ?? ''} ariaLabel="Lives at" hint={`Empty: ${defPath}.`} onChange={(v) => ed((e) => setOpt(e, 'path', v || undefined), 'path')} /> : <code>{a.path ?? defPath}</code>}</Def>
        <Def label="Items" show={edit || !!a.items}>
          {edit ? <TextInput mono value={a.items ?? ''} ariaLabel="Items" hint="Empty: every list line is an item." onChange={(v) => ed((e) => setOpt(e, 'items', v || undefined), 'items')} /> : <code>{a.items}</code>}
        </Def>
        <Def label="Validated by" show={edit || !!a.validator}>
          {edit ? <ScriptPick value={a.validator} title="Which script validates it?" onPick={(n) => ed((e) => (e.validator = n))} onClear={() => ed((e) => delete e.validator)} /> : a.validator ? <Chip kind="script" name={a.validator} /> : null}
        </Def>
      </Defs>
      {edit || a.template ? (
      <DocPanel
        title="Template"
        code={!edit && !!a.template && a.format !== 'markdown'}
        actions={
          edit ? (
            <>
              {a.template ? null : (
                <Button small onClick={skeleton}>
                  Start from a skeleton
                </Button>
              )}
              <ImportButton onFiles={([f]) => f && ed((e) => (e.template = f.text))}>Import a file</ImportButton>
            </>
          ) : undefined
        }
      >
        {edit ? (
          <DocText code label="Template" value={a.template ?? ''} placeholder="Optional: the shape every producer writes" onChange={(v) => ed((e) => setOpt(e, 'template', v || undefined), 'tpl')} />
        ) : a.template ? (
          a.format === 'markdown' ? (
            <div className="x-prose">
              <Markdown text={a.template} />
            </div>
          ) : (
            <CodeView text={a.template} />
          )
        ) : (
          null
        )}
      </DocPanel>
      ) : null}
    </>
  );
}

/* ───────── script ───────── */

function ScriptBody({ s, edit }: { s: ScriptDef; edit: boolean }) {
  const ed = (fn: (e: ScriptDef) => void, key?: string) => editEntity('script', s.name, fn, key);
  const take = (f: { name: string; text: string }) => editThen(() => ed((e) => ((e.body = f.text), (e.runtime = runtimeOf(f.name, f.text) ?? e.runtime))));
  return (
    <>
      <DelegatedCallout s={s} onImport={take} />
      <Defs label="How it runs">
        <Def label="Runtime">{edit ? <Segmented small label="Runtime" value={s.runtime} onChange={(v) => ed((e) => (e.runtime = v))} options={(['bash', 'python3', 'node'] as const).map((x) => ({ value: x, label: x }))} /> : s.runtime}</Def>
      </Defs>
      <DocPanel
        title="Code"
        path={`${s.body.replace(/\n$/, '').split('\n').length} lines`}
        code={!edit}
        actions={edit ? <ImportButton accept=".sh,.bash,.py,.js,.mjs,.cjs,text/*" onFiles={([f]) => f && take(f)}>Import a file</ImportButton> : undefined}
      >
        {edit ? <DocText code label="Script" value={s.body} onChange={(v) => ed((e) => (e.body = v), 'body')} /> : <CodeView text={s.body} />}
      </DocPanel>
    </>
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
    case 'plugin':
      return <PluginBody p={e as PluginDef} edit={edit} ed={(fn, key) => editEntity('plugin', e.name, fn, key)} />;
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

