/**
 * What a Library entity is, drawn as a picture of it (round 2) and edited in place (design-system
 * F8): an agent is a composition card (the agent and its model in the centre, what it is made of
 * around it) above its role prompt; a skill, rule, script or artifact type is a strip of facets and
 * its content as a document. Reading and editing share every section and position: only each
 * value swaps for its control. Fields that reference another entity are picked, never typed.
 */
import type { AgentDef, ArtifactType, Effort, RuleDef, ScriptDef, SkillDef, Slug, TargetId, WorkflowFile } from '@flowbench/schema';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FROM_WORDS, TARGET_NAME, modelOn, targetsOf } from '../targets/targets';
import { editor, useEditor } from '../store/editor';
import { entityOf, removeEntity, usagesOf, type AnyEntity } from '../store/ops';
import { href } from '../store/route';
import { Chip, Tag, Token } from '../ui/Chip';
import { Button, EmptyState, Segmented, Stepper, TagInput, TextArea, TextInput } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon, TypeIcon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { AddButton, ChipRow, RemovableChip } from '../inspector/common';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';
import { CLAUDE_TOOLS, CodeView, CompiledBody, DelegatedCallout, DocPanel, FilesEditor, FilesView, ImportButton, modelWords, runtimeOf, scriptTarget, skeletonOf, useCompiled } from './content';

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

/** One facet tile: a label and its value (or its control while editing). */
function Facet({ label, icon, children, help, wide, none }: { label: string; icon?: ReactNode; children: ReactNode; help?: ReactNode; wide?: boolean; none?: boolean }) {
  return (
    <div className={`fb-facet${wide ? ' is-wide' : ''}`}>
      <span className="x-k">
        {icon}
        {label}
      </span>
      <span className={`x-v${none ? ' is-none' : ''}`}>{children}</span>
      {help ? <span className="x-help">{help}</span> : null}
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
const entitiesOfKind = (lib: WorkflowFile['library'], kind: EntityKind): string[] => lib[COLLECTION[kind]].map((e: { name: string }) => e.name);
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

function PickList({ kind, owner, ownerKind, values, field }: { kind: 'skill' | 'rule' | 'agent'; owner: Slug; ownerKind: EntityKind; values: Slug[]; field: string }) {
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

/** A group around the hub: a labelled cluster of typed chips (or their controls). */
function Grp({ label, icon, count, children, stack, side }: { label: string; icon?: ReactNode; count?: number; children: ReactNode; stack?: boolean; side: 'l' | 'r' }) {
  return (
    <div className="fb-grp" data-side={side}>
      <div className="x-gh">
        {icon}
        {label}
        {count ? <span className="x-n">{count}</span> : null}
      </div>
      <div className={`x-gb${stack ? ' is-stack' : ''}`}>{children}</div>
    </div>
  );
}

/** Wires from each group to the hub, measured from the laid-out cards (redrawn on resize). */
function useWires(deps: unknown) {
  const box = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const draw = () => {
      const o = el.getBoundingClientRect();
      const hub = el.querySelector('.x-hub')?.getBoundingClientRect();
      if (!hub || getComputedStyle(el.querySelector('.x-wires')!).display === 'none') return setPaths([]);
      const cy = hub.top + hub.height / 2 - o.top;
      const out: string[] = [];
      el.querySelectorAll<HTMLElement>('.fb-grp[data-side]').forEach((g) => {
        const r = g.getBoundingClientRect();
        const y = r.top + 12 - o.top;
        if (g.dataset.side === 'l') {
          const x1 = r.right - o.left;
          const x2 = hub.left - o.left;
          const m = (x1 + x2) / 2;
          out.push(`M${x1},${y} C${m},${y} ${m},${cy} ${x2},${cy}`);
        } else {
          const x1 = r.left - o.left;
          const x2 = hub.right - o.left;
          const m = (x1 + x2) / 2;
          out.push(`M${x1},${y} C${m},${y} ${m},${cy} ${x2},${cy}`);
        }
      });
      const b = el.querySelector('.x-bounds')?.getBoundingClientRect();
      if (b) {
        const x = hub.left + hub.width / 2 - o.left;
        out.push(`M${x},${hub.bottom - o.top} L${x},${b.top - o.top}`);
      }
      setPaths(out);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    el.querySelectorAll('.fb-grp, .x-hub').forEach((g) => ro.observe(g));
    return () => ro.disconnect();
  }, [deps]);
  return { box, paths };
}

const WORKSPACE = { shared: 'Shared', worktree: 'Own worktree', readonly: 'Read-only' } as const;

function AgentComposition({ a, edit }: { a: AgentDef; edit: boolean }) {
  const n = a.name;
  const ed = (fn: (e: AgentDef) => void, key?: string) => editEntity('agent', n, fn, key);
  const doc = useEditor((s) => s.doc);
  const rules = doc.library.rules;
  const targets = targetsOf(doc);
  const multi = targets.length > 1 || targets[0]?.id !== 'claude';
  const model = a.model ?? 'inherit';
  const alias = ['inherit', 'sonnet', 'opus', 'haiku'].includes(model);
  const applying = rules.filter((r) => !a.rules?.includes(r.name) && (r.appliesTo === '*' || r.appliesTo.includes(a.name)));
  const perms = (['allow', 'ask', 'deny'] as const).filter((k) => edit || a.permissions?.[k]?.length);
  const permWord = { allow: 'Allow', ask: 'Ask first', deny: 'Deny' } as const;
  const { box, paths } = useWires(`${edit}:${JSON.stringify(a)}`);
  const skillsN = a.skills?.length ?? 0;
  const rulesN = (a.rules?.length ?? 0) + applying.length;
  return (
    <section className="fb-comp" ref={box} aria-label={`What ${n} is made of`}>
      <svg className="x-wires" aria-hidden>
        {paths.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </svg>
      <div className="x-row">
        <div className="x-side">
          <Grp side="l" label="Skills" icon={<TypeIcon kind={{ entity: 'skill' }} size={14} />} count={skillsN}>
            {edit ? <PickList kind="skill" owner={n} ownerKind="agent" values={a.skills ?? []} field="skills" /> : chips('skill', a.skills)}
          </Grp>
          <Grp side="l" label="Rules" icon={<TypeIcon kind={{ entity: 'rule' }} size={14} />} count={rulesN} stack={!!applying.length}>
            {edit ? <PickList kind="rule" owner={n} ownerKind="agent" values={a.rules ?? []} field="rules" /> : a.rules?.length ? <span className="x-line">{chips('rule', a.rules)}</span> : applying.length ? null : none}
            {applying.length ? (
              <span className="x-line">
                {applying.map((r) => (
                  <Chip key={r.name} kind="rule" name={r.name} title={`Rule ${r.name} · ${r.appliesTo === '*' ? 'applies to every agent' : 'applies to this agent'}: ${r.text}`} />
                ))}
                <span className="x-sub">{applying.some((r) => r.appliesTo === '*') ? 'applies to every agent' : 'applies to it'}</span>
              </span>
            ) : null}
          </Grp>
          {edit || a.files?.length ? (
            <Grp side="l" label="Files" count={a.files?.length}>
              {a.files?.length ? a.files.map((f) => <Tag key={f.path} mono>{f.path}</Tag>) : <span className="x-none">none; add them below</span>}
            </Grp>
          ) : null}
        </div>
        <div className="x-hub">
          <TypeIcon kind={{ entity: 'agent' }} size={28} />
          <span className="x-hn">{n}</span>
          {edit ? (
            <>
              <Pick
                label="Model"
                value={alias ? model : 'custom'}
                onChange={(v) => ed((e) => (v === 'custom' ? (e.model = 'claude-') : v === 'inherit' ? delete e.model : (e.model = v)))}
                options={[
                  { value: 'inherit', label: 'Inherit the model' },
                  { value: 'sonnet', label: 'Sonnet' },
                  { value: 'opus', label: 'Opus' },
                  { value: 'haiku', label: 'Haiku' },
                  { value: 'custom', label: 'A model id' },
                ]}
              />
              {!alias ? <TextInput mono value={model} ariaLabel="Model id" onChange={(v) => ed((e) => (e.model = v), 'model')} /> : null}
            </>
          ) : (
            <>
              <Tag mono title={modelWords(a.model)}>
                {model}
              </Tag>
              <span className="x-hm">{modelWords(a.model)}</span>
            </>
          )}
          {multi ? (
            <span className="x-targets">
              {targets.map((t) => {
                const r = modelOn(a, t);
                return edit ? (
                  <TextInput key={t.id} mono value={a.models?.[t.id] ?? ''} ariaLabel={`Model on ${TARGET_NAME[t.id]}`} placeholder={`On ${TARGET_NAME[t.id]}: ${t.id === 'claude' ? 'same' : 'model map'}`} onChange={(v) => ed((e) => setAgentModel(e, t.id, v), `models/${t.id}`)} />
                ) : (
                  <span key={t.id} title={`From ${FROM_WORDS[r.from]}`}>
                    {TARGET_NAME[t.id]}: {r.model ?? (r.from === 'session' ? 'inherit' : 'default')}
                  </span>
                );
              })}
            </span>
          ) : null}
        </div>
        <div className="x-side">
          <Grp side="r" label="Tools" count={a.tools?.length}>
            {edit ? (
              <TagInput mono values={a.tools ?? []} suggestions={TOOLS} placeholder="every tool" onChange={(v) => ed((e) => setOpt(e, 'tools', v))} />
            ) : a.tools ? (
              tokens(a.tools)
            ) : (
              <span className="x-none" title={CLAUDE_TOOLS.filter((t) => !a.disallowedTools?.includes(t)).join(', ')}>
                Every Claude Code tool
              </span>
            )}
          </Grp>
          {edit || a.disallowedTools?.length || perms.length ? (
            <Grp side="r" label="Permissions" stack>
              {edit || a.disallowedTools?.length ? (
                <span className="x-line">
                  <span className="x-k">Never use</span>
                  {edit ? <TagInput mono values={a.disallowedTools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'disallowedTools', v))} /> : tokens(a.disallowedTools, 'deny')}
                </span>
              ) : null}
              {perms.map((k) => (
                <span key={k} className="x-line">
                  <span className="x-k">{permWord[k]}</span>
                  {edit ? (
                    <TagInput
                      mono
                      values={a.permissions?.[k] ?? []}
                      placeholder={k === 'allow' ? 'Bash(git status)' : undefined}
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
                </span>
              ))}
            </Grp>
          ) : (
            <Grp side="r" label="Permissions">
              <span className="x-none">no extra rules</span>
            </Grp>
          )}
          <Grp side="r" label="Hooks" icon={<TypeIcon kind={{ entity: 'script' }} size={14} />} count={a.hooks?.length} stack={!!a.hooks?.length || edit}>
            {edit ? (
              <>
                {(a.hooks ?? []).map((h, i) => (
                  <span key={i} className="x-line">
                    <select className="fb-input" style={{ width: 'auto' }} value={h.event} onChange={(e) => ed((x) => (x.hooks![i]!.event = e.target.value))} aria-label="Hook event">
                      {[...new Set([h.event, ...HOOK_EVENTS])].map((ev) => (
                        <option key={ev}>{ev}</option>
                      ))}
                    </select>
                    <RemovableChip kind="script" name={h.script} onRemove={() => ed((x) => setOpt(x, 'hooks', x.hooks!.filter((_, j) => j !== i)))} />
                    <TextInput mono value={h.matcher ?? ''} placeholder="any tool" ariaLabel="Tool matcher" onChange={(v) => ed((x) => setOpt(x.hooks![i]!, 'matcher', v || undefined), `hook${i}`)} />
                  </span>
                ))}
                <ChipRow>
                  <AddButton onClick={() => editor().getState().pick({ kind: 'script', title: 'Which script runs on the hook?', allowNew: true, onPick: (s) => ed((x) => (x.hooks = [...(x.hooks ?? []), { event: 'PreToolUse', script: s }])) })}>Add hook</AddButton>
                </ChipRow>
              </>
            ) : a.hooks?.length ? (
              a.hooks.map((h, i) => (
                <span key={i} className="x-line">
                  <Token>{h.event}</Token>
                  {h.matcher ? <Token>{h.matcher}</Token> : null}
                  <Icon name="arrow" size={12} />
                  <Chip kind="script" name={h.script} />
                </span>
              ))
            ) : (
              none
            )}
          </Grp>
        </div>
      </div>
      <div className="x-bounds" aria-label="Bounds">
        <div className="x-bound">
          <span className="x-k">Workspace</span>
          {edit ? (
            <Pick label="Workspace" value={a.workspace ?? 'shared'} onChange={(v) => ed((e) => setOpt(e, 'workspace', v === 'shared' ? undefined : v))} options={Object.entries(WORKSPACE).map(([value, label]) => ({ value: value as keyof typeof WORKSPACE, label }))} />
          ) : (
            <span className="x-v">{WORKSPACE[(a.workspace ?? 'shared') as keyof typeof WORKSPACE] ?? a.workspace}</span>
          )}
        </div>
        <div className="x-bound">
          <span className="x-k">Memory</span>
          {edit ? (
            <Pick label="Memory" value={a.memory ?? 'none'} onChange={(v) => ed((e) => setOpt(e, 'memory', v === 'none' ? undefined : v))} options={(['none', 'project', 'user', 'local'] as const).map((x) => ({ value: x, label: x === 'none' ? 'None' : `${x[0]!.toUpperCase()}${x.slice(1)}` }))} />
          ) : (
            <span className={`x-v${a.memory ? '' : ' is-none'}`}>{a.memory ?? 'None'}</span>
          )}
        </div>
        <div className="x-bound">
          <span className="x-k">Effort</span>
          {edit ? (
            <Pick<Effort | ''> label="Effort" value={a.effort ?? ''} onChange={(v) => ed((e) => setOpt(e, 'effort', v || undefined))} options={[{ value: '', label: 'Default' }, ...(['low', 'medium', 'high', 'xhigh', 'max'] as const).map((x) => ({ value: x, label: x }))]} />
          ) : (
            <span className={`x-v${a.effort ? '' : ' is-none'}`}>{a.effort ?? 'Default'}</span>
          )}
        </div>
        <div className="x-bound">
          <span className="x-k">Max turns</span>
          {edit ? (
            <Stepper ariaLabel="Max turns" min={1} max={500} value={a.limits?.maxTurns} placeholder="none" onChange={(v) => ed((e) => (v ? (e.limits = { maxTurns: v }) : delete e.limits))} />
          ) : (
            <span className={`x-v${a.limits?.maxTurns ? '' : ' is-none'}`}>{a.limits?.maxTurns ?? 'No limit'}</span>
          )}
        </div>
      </div>
    </section>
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
        <TextArea mono rows={12} value={a.system} placeholder="You are… (Markdown)" onChange={(v) => editEntity<AgentDef>('agent', a.name, (e) => (e.system = v), 'system')} />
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

function FilesSec({ edit, files, target, hint, onChange }: { edit: boolean; files: AgentDef['files']; target: Parameters<typeof FilesView>[0]['target']; hint: string; onChange: (v: NonNullable<AgentDef['files']>) => void }) {
  if (!edit && !files?.length) return null;
  return (
    <ESec title="Files it carries" count={files?.length || undefined}>
      {edit ? (
        <>
          <p className="fb-note">{hint}</p>
          <FilesEditor files={files ?? []} target={target} onChange={onChange} />
        </>
      ) : (
        <FilesView files={files} target={target} />
      )}
    </ESec>
  );
}

function AgentBody({ a, edit }: { a: AgentDef; edit: boolean }) {
  return (
    <>
      <AgentComposition a={a} edit={edit} />
      <RolePrompt a={a} edit={edit} />
      <FilesSec edit={edit} files={a.files} target={(f) => `.flowbench/files/${a.name}/${f.path}`} hint="Reference files the agent reads (checklists, examples). Its prompt is told where they are." onChange={(v) => editEntity<AgentDef>('agent', a.name, (e) => setOpt(e, 'files', v))} />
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
      <div className="fb-facets" aria-label="How it runs">
        <Facet label="Invoked by">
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
        </Facet>
        <Facet label="Runs">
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
        </Facet>
        <Facet label="Tools it may use" none={!edit && !s.allowedTools?.length}>
          {edit ? <TagInput mono values={s.allowedTools ?? []} suggestions={TOOLS} onChange={(v) => ed((e) => setOpt(e, 'allowedTools', v))} /> : s.allowedTools?.length ? tokens(s.allowedTools) : 'Whatever its agent has'}
        </Facet>
      </div>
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
          <TextArea mono rows={14} value={s.instructions} onChange={(v) => ed((e) => (e.instructions = v), 'instr')} />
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
      <FilesSec edit={edit} files={s.files} target={(f) => `.claude/skills/${dir}/${f.path}`} hint="Scripts, templates and references next to SKILL.md; the skill can point at them by relative path." onChange={(v) => ed((e) => setOpt(e, 'files', v))} />
    </>
  );
}

/* ───────── rule ───────── */

function RuleBody({ r, edit }: { r: RuleDef; edit: boolean }) {
  const ed = (fn: (e: RuleDef) => void, key?: string) => editEntity('rule', r.name, fn, key);
  const check = useEditor((s) => (r.check ? s.doc.library.scripts.find((x) => x.name === r.check) : undefined));
  return (
    <>
      <DocPanel title="What it says">
        {edit ? <TextArea rows={4} value={r.text} placeholder="One rule, in plain words" onChange={(v) => ed((e) => (e.text = v), 'text')} /> : <p className="x-quote">{r.text || <span className="x-none">No text yet.</span>}</p>}
      </DocPanel>
      <div className="fb-facets">
        <Facet label="Applies to" icon={<TypeIcon kind={{ entity: 'agent' }} size={14} />}>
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
        </Facet>
        <Facet label="Checked by" icon={<TypeIcon kind={{ entity: 'script' }} size={14} />} none={!edit && !r.check} help={edit ? 'A script the agent runs before it reports; exit 0 keeps the work.' : undefined}>
          {edit ? <ScriptPick value={r.check} title="Which script checks this rule?" onPick={(n) => ed((e) => (e.check = n))} onClear={() => ed((e) => delete e.check)} /> : r.check ? <Chip kind="script" name={r.check} /> : 'Words only, no script'}
        </Facet>
      </div>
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
      <div className="fb-facets" aria-label="Facets">
        <Facet label="Format">{edit ? <Pick label="Format" value={a.format} onChange={(v) => ed((e) => (e.format = v))} options={FORMATS.map((x) => ({ value: x, label: x }))} /> : a.format}</Facet>
        <Facet label="Lives at" help={edit ? '{run} {step} {item} {attempt} are filled in at run time.' : a.path ? undefined : 'the default place'}>
          {edit ? <TextInput mono value={a.path ?? ''} ariaLabel="Lives at" placeholder={defPath} onChange={(v) => ed((e) => setOpt(e, 'path', v || undefined), 'path')} /> : <code>{a.path ?? defPath}</code>}
        </Facet>
        {edit || a.items ? (
        <Facet label="Items" help={edit ? 'For a list a step runs once per item: the pattern each item line matches.' : undefined}>
          {edit ? <TextInput mono value={a.items ?? ''} ariaLabel="Items" placeholder="every list line" onChange={(v) => ed((e) => setOpt(e, 'items', v || undefined), 'items')} /> : a.items ? <code>{a.items}</code> : 'Every list line'}
        </Facet>
        ) : null}
        <Facet label="Validated by" icon={<TypeIcon kind={{ entity: 'script' }} size={14} />} none={!edit && !a.validator}>
          {edit ? <ScriptPick value={a.validator} title="Which script validates it?" onPick={(n) => ed((e) => (e.validator = n))} onClear={() => ed((e) => delete e.validator)} /> : a.validator ? <Chip kind="script" name={a.validator} /> : 'Nothing'}
        </Facet>
      </div>
      <DocPanel
        title="Template"
        path={a.template && !edit ? `.flowbench/artifacts/${a.name}.md` : undefined}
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
        foot={a.template && !edit ? 'Every block that writes it follows this shape.' : undefined}
      >
        {edit ? (
          <TextArea mono rows={10} value={a.template ?? ''} placeholder="Optional: the shape every producer writes" onChange={(v) => ed((e) => setOpt(e, 'template', v || undefined), 'tpl')} />
        ) : a.template ? (
          a.format === 'markdown' ? (
            <div className="x-prose">
              <Markdown text={a.template} />
            </div>
          ) : (
            <CodeView text={a.template} />
          )
        ) : (
          <EmptyState inline glyph={<TypeIcon kind={{ entity: 'artifact' }} />} action={<Button small onClick={skeleton}>Start from a skeleton</Button>}>
            No template: each producer writes whatever its step asks.
          </EmptyState>
        )}
      </DocPanel>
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
      <div className="fb-facets">
        <Facet label="Runtime">{edit ? <Segmented small label="Runtime" value={s.runtime} onChange={(v) => ed((e) => (e.runtime = v))} options={(['bash', 'python3', 'node'] as const).map((x) => ({ value: x, label: x }))} /> : s.runtime}</Facet>
        <Facet label="Lands at">
          <code>{scriptTarget(s)}</code>
        </Facet>
        <Facet label="Verdict">Exit 0 passes, anything else fails</Facet>
      </div>
      <DocPanel
        title="Code"
        path={`${s.body.replace(/\n$/, '').split('\n').length} lines`}
        code={!edit}
        actions={edit ? <ImportButton accept=".sh,.bash,.py,.js,.mjs,.cjs,text/*" onFiles={([f]) => f && take(f)}>Import a file</ImportButton> : undefined}
        foot={edit ? <>May use {'{{param}}'} for baked-in parameters.</> : undefined}
      >
        {edit ? <TextArea mono rows={18} value={s.body} onChange={(v) => ed((e) => (e.body = v), 'body')} /> : <CodeView text={s.body} />}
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
