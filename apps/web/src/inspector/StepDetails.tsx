/**
 * Details of one block, top to bottom: its name, what it uses (definition vs use: "Comes with" /
 * "This step adds"), its task, its connections. Every empty or rarely used field sits under one
 * "More" (Figma's properties panel, n8n's Parameters vs Settings). View only renders values as text.
 */
import { nameOf as stepNameOf } from '../store/names';
import { buildGraph, downstreamOf, looseStep, namesIn, needsOf, workflowPorts } from '@flowbench/core';
import { looseWords } from '../ui/loose';
import { setLimit } from '../store/limits';
import type { AgentStep, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { useMemo, type ReactNode } from 'react';
import { editor } from '../store/editor';
import { setDecisions, slugify, wfOf, workflowUsers } from '../store/ops';
import { moveToOwnWorkflow } from '../store/split';
import { Chip, StepChip, Token } from '../ui/Chip';
import { Button, Field, Fold, ReadOnly, Segmented, Stepper, TagInput, TextArea, TextInput } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { AddButton, ChipRow, editStep, pickThen, prune, Removable, RemovableChip, RemoveButton, Row, Text, useLocked } from './common';
import { PortsEditor } from './Ports';
import { PromptPreview } from './Prompt';

/** What a kind puts in the main column, and what it folds under More. */
interface Parts {
  main: ReactNode;
  more: ReactNode;
}

export function StepDetails({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Step }) {
  const locked = useLocked();
  const parts = kindParts(doc, wf, step, locked);
  const derived = useMemo(() => {
    const w = wfOf(doc, wf);
    if (!w) return step.id;
    const plain: Step = { ...step };
    delete plain.name;
    return namesIn({ ...w, steps: w.steps.map((x) => (x.id === step.id ? plain : x)) }, doc, workflowPorts(w, doc)).get(step.id) ?? step.id;
  }, [doc, wf, step]);
  const note = step.description ?? '';
  const noteField = locked ? (
    <Text>{note}</Text>
  ) : (
    <Field label="Note">
      <TextArea rows={2} value={note} onChange={(v) => editStep(wf, step.id, (s) => (v ? (s.description = v) : delete s.description), 'desc')} />
    </Field>
  );
  return (
    <>
      {!locked ? (
        <div className="x-name">
          {/* ADR-0052: a block shows the name it gets from what it runs unless the person types one. */}
          <Field label="Name" hint={step.name === undefined ? `Shows "${derived}", from what it runs. Type to give it a name of its own.` : `Clear it to show "${derived}", from what it runs.`}>
            <TextInput value={step.name ?? ''} ariaLabel="Block name" onChange={(v) => editStep(wf, step.id, (s) => (v.trim() ? (s.name = v) : delete s.name), 'name')} />
          </Field>
        </div>
      ) : null}
      {note ? noteField : null}
      {parts.main}
      <PortsEditor doc={doc} wf={wf} step={step} />
      <Fold title="More">
        {parts.more}
        {!note && !locked ? noteField : null}
        <Row label="File name">
          <code>{step.id}</code>
        </Row>
      </Fold>
    </>
  );
}

function kindParts(doc: WorkflowFile, wf: Slug, step: Step, locked: boolean): Parts {
  switch (step.kind) {
    case 'agent':
      return { main: <AgentMain doc={doc} wf={wf} step={step} />, more: <AgentMore doc={doc} wf={wf} step={step} /> };
    case 'trigger':
      return triggerParts(doc, wf, step, locked);
    case 'script':
    case 'check':
      return scriptParts(doc, wf, step, locked);
    case 'gate': {
      const decisions = step.decisions ?? ['approve', 'reject'];
      const approvers = step.approvers ?? [];
      const who = locked ? (
        <Row label="Who decides">{approvers.join(', ')}</Row>
      ) : (
        <Field label="Who decides">
          <TagInput values={approvers} hint="Empty: whoever runs it approves." onChange={(v) => editStep<'gate'>(wf, step.id, (s) => prune(Object.assign(s, { approvers: v })))} />
        </Field>
      );
      return {
        main: (
          <>
            {locked ? (
              <Row label="Question">{step.question}</Row>
            ) : (
              <Field label="Question">
                <TextArea rows={2} value={step.question} onChange={(v) => editStep<'gate'>(wf, step.id, (s) => (s.question = v), 'q')} />
              </Field>
            )}
            {approvers.length ? who : null}
          </>
        ),
        more: (
          <>
            {!approvers.length && !locked ? who : null}
            {!locked ? (
              <Field label="Decision names">
                <TagInput mono values={decisions} clean={(v) => slugify(v)} onChange={(v) => editStep<'gate'>(wf, step.id, (s, d) => setDecisions(d, wf, s, v))} />
              </Field>
            ) : null}
          </>
        ),
      };
    }
    case 'workflow': {
      const nested = wfOf(doc, step.workflow);
      return {
        main: (
          <>
            <Row label="Runs">
              <Chip
                kind="workflow"
                name={nested?.name ?? step.workflow}
                id={step.workflow}
                {...(nested ? {} : { missing: true })}
                {...(locked
                  ? {}
                  : { picks: true, 'aria-label': `Runs ${nested?.name ?? step.workflow}. Change the sub-workflow`, onClick: () => pickThen({ kind: 'workflow', title: 'Which sub-workflow does this block run?', allowNew: true, onPick: (n) => editStep<'workflow'>(wf, step.id, (s) => (s.workflow = n)) }) })}
              />
            </Row>
          </>
        ),
        more: null,
      };
    }
    case 'end': {
      const result = step.result ?? 'success';
      const word = { success: 'Success', failure: 'Failure', cancelled: 'Cancelled' } as const;
      return {
        main: locked ? (
          <>
            <Row label="Result">{word[result]}</Row>
            {step.deliver ? <Row label="Deliver">{step.deliver}</Row> : null}
          </>
        ) : (
          <>
            <Field label="Result">
              <Segmented
                label="Result"
                value={result}
                onChange={(r) => editStep<'end'>(wf, step.id, (s) => (r === 'success' ? delete s.result : (s.result = r)))}
                options={(['success', 'failure', 'cancelled'] as const).map((v) => ({ value: v, label: word[v] }))}
              />
            </Field>
            <Field label="Deliver" hint="What to do with what arrives, in words, e.g. open a PR.">
              <TextArea rows={2} value={step.deliver ?? ''} onChange={(v) => editStep<'end'>(wf, step.id, (s) => (v ? (s.deliver = v) : delete s.deliver), 'deliver')} />
            </Field>
          </>
        ),
        more: null,
      };
    }
  }
}

function triggerParts(doc: WorkflowFile, wf: Slug, step: Extract<Step, { kind: 'trigger' }>, locked: boolean): Parts {
  const users = workflowUsers(doc, wf);
  const where = [...new Set(users.map((u) => doc.workflows.find((w) => w.id === u.workflow)?.name ?? u.workflow))].join(', ');
  const ways = [
    { value: 'manual' as const, label: 'Command' },
    { value: 'schedule' as const, label: 'Schedule' },
    { value: 'event' as const, label: 'Event' },
    ...(wf === doc.root ? [] : [{ value: 'called' as const, label: 'Inside another workflow' }]),
  ];
  const many = (wfOf(doc, wf)?.steps.filter((x) => x.kind === 'trigger').length ?? 0) > 1;
  const hint = (
    <Field label="What to type after the command">
      <TextInput mono value={step.argumentHint ?? ''} hint="Shown after the command, e.g. <ticket key or file>. Empty: none." onChange={(v) => editStep<'trigger'>(wf, step.id, (s) => (v ? (s.argumentHint = v) : delete s.argumentHint), 'arg')} />
    </Field>
  );
  const consequence = !users.length
    ? step.on === 'called'
      ? 'No workflow uses this sub-workflow yet, so it never runs.'
      : undefined
    : step.on === 'called'
      ? undefined
      : `Also runs as a block in ${where}; there the block starts it.`;
  return {
    main: (
      <>
        {locked ? (
          <Row label="Starts by">
            {ways.find((w) => w.value === step.on)?.label}
            {step.on !== 'called' ? <code>/{step.command ?? step.id}</code> : null}
            {step.argumentHint ? <code>{step.argumentHint}</code> : null}
          </Row>
        ) : (
          <>
            <Field label="Starts by">
              <Segmented label="How it starts" value={step.on} onChange={(on) => editStep<'trigger'>(wf, step.id, (s) => (s.on = on))} options={ways} />
            </Field>
            {step.on !== 'called' ? (
              <Field label="Slash command">
                <TextInput mono value={step.command ?? ''} hint={`Empty: /${step.id}.`} onChange={(v) => editStep<'trigger'>(wf, step.id, (s) => (v ? (s.command = slugify(v)) : delete s.command), 'cmd')} />
              </Field>
            ) : null}
            {step.on !== 'called' && step.argumentHint ? hint : null}
          </>
        )}
        {consequence ? <p className="fb-note">{consequence}</p> : null}
        {many ? (
          <div className="fb-callout">
            A workflow starts at one Trigger.
            {!locked ? (
              <Button size="md" onClick={() => moveToOwnWorkflow(wf, [step.id])}>
                Move this one to its own workflow
              </Button>
            ) : null}
          </div>
        ) : null}
      </>
    ),
    more: !locked && step.on !== 'called' && !step.argumentHint ? hint : null,
  };
}

function scriptParts(doc: WorkflowFile, wf: Slug, step: Extract<Step, { kind: 'script' | 'check' }>, locked: boolean): Parts {
  const w = wfOf(doc, wf);
  const ports = w ? workflowPorts(w, doc).get(step.id) : undefined;
  const args = step.args ?? [];
  const refs = [...(ports?.inputs ?? []).map((p) => ({ ref: `{{in.${p.name}}}`, label: p.name })), ...(ports?.outputs ?? []).filter((p) => step.kind === 'script' || p.name !== 'pass').map((p) => ({ ref: `{{out.${p.name}}}`, label: p.name }))].filter((r) => !args.includes(r.ref));
  const def = doc.library.scripts.find((x) => x.name === step.script);
  const argsField = locked ? (
    <Row label="Arguments">
      {args.map((a) => (
        <Token key={a}>{a}</Token>
      ))}
    </Row>
  ) : (
    <>
      <Field label="Arguments">
        <TagInput mono values={args} onChange={(v) => editStep<'script' | 'check'>(wf, step.id, (s) => prune(Object.assign(s, { args: v })))} />
      </Field>
      {refs.length ? (
        <div className="fb-argrefs">
          {refs.map((r) => (
            <AddButton key={r.ref} label={`Add the path of ${r.label} as an argument`} onClick={() => editStep<'script' | 'check'>(wf, step.id, (s) => (s.args = [...(s.args ?? []), r.ref]))}>
              Path of {r.label}
            </AddButton>
          ))}
        </div>
      ) : null}
    </>
  );
  const limit = locked ? (
    <Row label="Time limit">{step.timeoutSeconds} s</Row>
  ) : (
    <Field label="Time limit (seconds)">
      <Stepper ariaLabel="Time limit" min={1} max={7200} value={step.timeoutSeconds} hint="Seconds. Empty: no time limit." onChange={(v) => editStep<'script' | 'check'>(wf, step.id, (s) => prune(Object.assign(s, { timeoutSeconds: v })))} />
    </Field>
  );
  return {
    main: (
      <>
        <Row label="Script">
          <Chip
            kind="script"
            name={step.script}
            {...(def ? {} : { missing: true })}
            {...(locked
              ? {}
              : { picks: true, 'aria-label': `Runs ${step.script}. Change the script`, onClick: () => pickThen({ kind: 'script', title: step.kind === 'check' ? 'Which script decides pass or fail?' : 'Which script runs?', allowNew: true, onPick: (n) => editStep<'script' | 'check'>(wf, step.id, (s) => (s.script = n)) }) })}
          />
        </Row>
        {args.length ? argsField : null}
        {step.timeoutSeconds ? limit : null}
      </>
    ),
    more: locked ? null : (
      <>
        {!args.length ? argsField : null}
        {!step.timeoutSeconds ? limit : null}
      </>
    ),
  };
}

/* ───────── Agent step ───────── */

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Swaps the agent and says in one line what the step loses or gains (with Undo). */
function swapAgent(wf: Slug, step: AgentStep, to: Slug): void {
  const lib = editor().getState().doc.library.agents;
  const was = lib.find((a) => a.name === step.agent);
  const now = lib.find((a) => a.name === to);
  const has = (a: typeof was) => new Set([...(a?.skills ?? []), ...(a?.rules ?? [])]);
  const before = has(was);
  const after = has(now);
  const lost = [...before].filter((x) => !after.has(x));
  const gained = [...after].filter((x) => !before.has(x));
  editStep<'agent'>(wf, step.id, (s) => {
    s.agent = to;
  });
  const parts = [
    now && !now.system.trim()
      ? `"${stepNameOf(editor().getState().doc, wf, step.id)}" now uses ${to}; its role prompt is empty.`
      : `"${stepNameOf(editor().getState().doc, wf, step.id)}" now uses ${to}.`,
  ];
  if (lost.length) parts.push(`${list(lost)} came with ${step.agent} and ${lost.length > 1 ? 'are' : 'is'} no longer on this step.`);
  if (gained.length) parts.push(`${list(gained)} ${gained.length > 1 ? 'come' : 'comes'} with ${to}.`);
  editor().getState().toast(parts.join(' '), true);
}

function SkillRules({ wf, step, which }: { wf: Slug; step: AgentStep; which: 'skills' | 'rules' }) {
  const locked = useLocked();
  const doc = editor().getState().doc;
  const own = doc.library.agents.find((a) => a.name === step.agent)?.[which] ?? [];
  const mine = step[which] ?? [];
  const kind = which === 'skills' ? 'skill' : 'rule';
  const set = (v: Slug[]) => editStep<'agent'>(wf, step.id, (s) => prune(Object.assign(s, { [which]: v })));
  return (
    <Row label={which === 'skills' ? 'Skills' : 'Rules'}>
      {mine.map((n) => (locked ? <Chip key={n} kind={kind} name={n} added /> : <RemovableChip key={n} kind={kind} name={n} added onRemove={() => set(mine.filter((x) => x !== n))} />))}
      {!locked ? (
        <AddButton onClick={() => pickThen({ kind, title: `Add a ${kind} to this step`, exclude: [...own, ...mine], onPick: (n) => set([...mine, n]) })}>{which === 'skills' ? 'Add skill…' : 'Add rule…'}</AddButton>
      ) : null}
    </Row>
  );
}

function DoneWhen({ wf, step }: { wf: Slug; step: AgentStep }) {
  const locked = useLocked();
  const doc = editor().getState().doc;
  const w = wfOf(doc, wf)!;
  const judges = (() => {
    const after = downstreamOf(buildGraph(w), step.id);
    return w.steps.filter((s) => (s.kind === 'check' || s.kind === 'gate') && after.has(s.id)).map((s) => s.id);
  })();
  const items = step.doneWhen ?? [];
  const pickJudge = (i: number) => () => pickThen({ kind: 'step', title: 'Which block checks this?', steps: judges, onPick: (id) => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen![i]!.judgedBy = id)) });
  return (
    <div className="fb-crits">
      <span className="x-l">Done when</span>
      {items.length ? (
        <ul>
          {items.map((d, i) => {
            const judge = d.judgedBy ? w.steps.find((s) => s.id === d.judgedBy) : undefined;
            const by = judge ? stepNameOf(doc, wf, judge.id) : d.judgedBy ? 'a missing block' : 'the agent itself';
            return (
              <li key={i}>
                {locked ? (
                  <Text>{d.text}</Text>
                ) : (
                  <TextInput value={d.text} hint="What must be true when it is done." ariaLabel={`Done when, criterion ${i + 1}`} onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen![i]!.text = v), `done${i}`)} />
                )}
                <div className="x-by">
                  checked by{' '}
                  {locked ? (
                    judge ? <StepChip step={judge} workflow={wf} /> : <span>{by}</span>
                  ) : judge ? (
                    <StepChip step={judge} workflow={wf} picks aria-label={`Checked by ${by}. Change the checker`} onClick={pickJudge(i)} />
                  ) : (
                    <Button kind="quiet" size="md" aria-label={`Checked by ${by}. Change the checker`} aria-haspopup="dialog" onClick={pickJudge(i)}>
                      {by}
                      <Icon name="menu" size={14} />
                    </Button>
                  )}
                  {!locked ? (
                    <RemoveButton
                      label={`Remove criterion ${i + 1}`}
                      onClick={() => {
                        editStep<'agent'>(wf, step.id, (s) => prune(Object.assign(s, { doneWhen: s.doneWhen!.filter((_, j) => j !== i) })));
                        requestAnimationFrame(() => document.querySelector<HTMLElement>('.fb-inspector .fb-crits .fb-addt')?.focus());
                      }}
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {!locked ? (
        <AddButton
          onClick={() => {
            editStep<'agent'>(wf, step.id, (s) => (s.doneWhen = [...(s.doneWhen ?? []), { text: '' }]));
            requestAnimationFrame(() => {
              const all = document.querySelectorAll<HTMLInputElement>('.fb-inspector .fb-crits li input');
              all[all.length - 1]?.focus();
            });
          }}
        >
          Add criterion
        </AddButton>
      ) : null}
    </div>
  );
}

function AgentMain({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: AgentStep }) {
  const locked = useLocked();
  const agent = doc.library.agents.find((a) => a.name === step.agent);
  const comes = [...(agent?.plugins ?? []).map((n) => ['plugin', n] as const), ...(agent?.skills ?? []).map((n) => ['skill', n] as const), ...(agent?.rules ?? []).map((n) => ['rule', n] as const)];
  return (
    <>
      <Row label="Agent">
        <Chip
          kind="agent"
          name={step.agent || 'none'}
          {...(agent ? {} : { missing: true })}
          {...(locked
            ? {}
            : { picks: true, className: 'x-change', 'aria-label': `Runs on ${step.agent || 'no agent'}. Change the agent`, onClick: () => pickThen({ kind: 'agent', title: 'Which agent runs this step?', allowNew: true, onPick: (n) => swapAgent(wf, step, n) }) })}
        />
      </Row>
      {!agent && step.agent ? <p className="x-prob is-err">Not in the Library. Change it, or make it in the Library.</p> : null}
      {comes.length ? (
        <Row label="Comes with">
          <ChipRow>
            {comes.map(([k, n]) => (
              <Chip key={n} kind={k} name={n} />
            ))}
          </ChipRow>
        </Row>
      ) : null}

      <Needs doc={doc} wf={wf} step={step} />
      {locked ? (
        step.task ? (
          <ReadOnly label="Task">
            <Text>{step.task}</Text>
          </ReadOnly>
        ) : null
      ) : (
        <Field label="Task">
          <TextArea rows={4} value={step.task} ariaLabel="Task" placeholder="What this step does, in Markdown" onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (s.task = v), 'task')} />
        </Field>
      )}
      {step.skills?.length ? <SkillRules wf={wf} step={step} which="skills" /> : null}
      {step.rules?.length ? <SkillRules wf={wf} step={step} which="rules" /> : null}
      {step.doneWhen?.length ? <DoneWhen wf={wf} step={step} /> : null}
      <Loose doc={doc} step={step} />
    </>
  );
}

/** ADR-0068: a done-when and a turn limit make a loose step; one line says what that means. */
export function Loose({ doc, step }: { doc: WorkflowFile; step: AgentStep }) {
  const loose = looseStep(new Map(doc.library.agents.map((a) => [a.name, a])), step);
  if (!loose) return null;
  return (
    <p className="x-loose" data-loose={loose.turns}>
      <Icon name="loop" size={14} /> {looseWords(loose)}
    </p>
  );
}

/** What kind of outside tool the step needs ("tracker"), never a vendor: each repo picks the plugin (core needs). */
function Needs({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: AgentStep }) {
  const locked = useLocked();
  const kinds = [...new Set((doc.library.plugins ?? []).flatMap((p) => p.provides ?? []))];
  const needs = needsOf(step);
  if (!needs.length && (locked || !kinds.length)) return null;
  if (locked)
    return (
      <Row label="Needs">
        {needs.map((n) => (
          <Token key={n.capability}>{n.optional ? `${n.capability} (optional)` : n.capability}</Token>
        ))}
      </Row>
    );
  return (
    <Field label="Needs" hint="A kind of tool, not a vendor. Each repo picks the plugin that fills it.">
      <TagInput
        mono
        values={needs.map((n) => n.capability)}
        hint={`e.g. ${kinds[0] ?? 'tracker'}`}
        suggestions={kinds}
        clean={(w) => w.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')}
        onChange={(v) =>
          editStep<'agent'>(wf, step.id, (s) => {
            const keep = new Map(needs.map((n) => [n.capability, n.optional]));
            const next = v.map((c) => (keep.get(c) ? { capability: c, optional: true } : c));
            if (next.length) s.needs = next;
            else delete s.needs;
          })
        }
      />
    </Field>
  );
}

/** ADR-0063: whether each try a loop sends back starts a new session (the default) or goes on in its last one. */
export function EachTry({ wf, step }: { wf: Slug; step: AgentStep }) {
  return (
    <Field label="Each try" hint="When a loop sends the work back here.">
      <Segmented
        label="Each try"
        value={step.session ?? 'fresh'}
        onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (v === 'keep' ? (s.session = 'keep') : delete s.session))}
        options={[
          { value: 'fresh' as const, label: 'Start fresh' },
          { value: 'keep' as const, label: 'Continue the session' },
        ]}
      />
    </Field>
  );
}

function AgentMore({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: AgentStep }) {
  const locked = useLocked();
  const agent = doc.library.agents.find((a) => a.name === step.agent);
  const w = wfOf(doc, wf)!;
  const agentSteps = w.steps.filter((s) => s.kind === 'agent' && s.id !== step.id).map((s) => s.id);
  const peers = step.peers ?? [];
  const setPeers = (v: Slug[]) => editStep<'agent'>(wf, step.id, (s) => prune(Object.assign(s, { peers: v })));
  return (
    <>
      {!locked && !step.skills?.length ? <SkillRules wf={wf} step={step} which="skills" /> : null}
      {!locked && !step.rules?.length ? <SkillRules wf={wf} step={step} which="rules" /> : null}
      {!locked && !step.doneWhen?.length ? <DoneWhen wf={wf} step={step} /> : null}
      {locked ? (
        <>
          {step.limits?.maxTurns ? <Row label="Max turns">{step.limits.maxTurns}</Row> : null}
          {step.limits?.maxTokens ? <Row label="Token limit">{step.limits.maxTokens.toLocaleString('en-US')}</Row> : null}
          {step.canAskHuman ? <Row label="Questions">Asks you directly</Row> : null}
          {step.session === 'keep' ? <Row label="Each try">Continues the session</Row> : null}
        </>
      ) : (
        <>
          <Field label="Max turns">
            <Stepper ariaLabel="Max turns" min={1} max={500} value={step.limits?.maxTurns} hint={agent?.limits?.maxTurns ? `Empty: the agent's ${String(agent.limits.maxTurns)}.` : "Empty: the agent's limit."} onChange={(v) => editStep<'agent'>(wf, step.id, (s) => setLimit(s, 'maxTurns', v))} />
          </Field>
          <Field label="Token limit">
            <Stepper ariaLabel="Token limit" min={1_000} max={100_000_000} value={step.limits?.maxTokens} hint={agent?.limits?.maxTokens ? `What one try may spend. Empty: the agent's ${agent.limits.maxTokens.toLocaleString('en-US')}.` : 'What one try may spend; past it, the step stops and asks you. Empty: no limit.'} onChange={(v) => editStep<'agent'>(wf, step.id, (s) => setLimit(s, 'maxTokens', v))} />
          </Field>
          <label className="fb-check">
            <input type="checkbox" checked={!!step.canAskHuman} onChange={(e) => editStep<'agent'>(wf, step.id, (s) => (e.target.checked ? (s.canAskHuman = true) : delete s.canAskHuman))} />
            May ask you directly (otherwise its questions go to whoever started it)
          </label>
          <EachTry wf={wf} step={step} />
        </>
      )}
      {!locked || peers.length ? (
        <Row label="Peers">
          {peers.map((id) => {
            const p = w.steps.find((s) => s.id === id);
            if (!p) return null;
            return locked ? (
              <StepChip key={id} step={p} workflow={wf} />
            ) : (
              <Removable key={id} label={`Remove ${stepNameOf(doc, wf, p.id)}`} onRemove={() => setPeers(peers.filter((x) => x !== id))}>
                <StepChip step={p} workflow={wf} />
              </Removable>
            );
          })}
          {!locked ? (
            <AddButton onClick={() => pickThen({ kind: 'step', title: 'Which Agent step may it message without a connection?', steps: agentSteps, exclude: peers, onPick: (id) => setPeers([...peers, id]) })}>Add peer…</AddButton>
          ) : null}
        </Row>
      ) : null}
      <Fold title="Prompt">
        <PromptPreview doc={doc} workflow={wf} step={step} />
      </Fold>
    </>
  );
}
