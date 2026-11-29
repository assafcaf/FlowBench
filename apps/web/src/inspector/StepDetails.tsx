/**
 * Details of one block, top to bottom: its name, what it uses (definition vs use: "Comes with" /
 * "This step adds"), its task, its connections. Every empty or rarely used field sits under one
 * "More" (Figma's properties panel, n8n's Parameters vs Settings). View only renders values as text.
 */
import { buildGraph, downstreamOf, workflowPorts } from '@flowbench/core';
import type { AgentStep, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { useState, type ReactNode } from 'react';
import { editor } from '../store/editor';
import { nestedPorts, slugify, syncWorkflowPorts, uniqueName, wfOf, workflowPortsStale, workflowUsers } from '../store/ops';
import { moveToOwnWorkflow } from '../store/split';
import { Chip, StepChip, Token } from '../ui/Chip';
import { Button, Field, Fold, Segmented, Stepper, TagInput, TextArea, TextInput } from '../ui/controls';
import { Icon, TypeIcon } from '../ui/Icon';
import { AddButton, ChipRow, editStep, pickThen, prune, RemovableChip, Row, Text, useLocked } from './common';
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
          <Field label="Name">
            <TextInput value={step.name} ariaLabel="Block name" onChange={(v) => editStep(wf, step.id, (s) => (s.name = v), 'name')} />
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
          <TagInput values={approvers} placeholder="Whoever runs it" onChange={(v) => editStep<'gate'>(wf, step.id, (s) => prune(Object.assign(s, { approvers: v })))} />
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
                <TagInput mono values={decisions} clean={(v) => slugify(v)} onChange={(v) => editStep<'gate'>(wf, step.id, (s) => (s.decisions = v))} />
              </Field>
            ) : null}
          </>
        ),
      };
    }
    case 'workflow': {
      const nested = wfOf(doc, step.workflow);
      const stale = workflowPortsStale(doc, step);
      return {
        main: (
          <>
            <Row label="Runs">
              <Chip kind="workflow" name={nested?.name ?? step.workflow} id={step.workflow} {...(nested ? {} : { missing: true })} />
              {!locked ? (
                <Button
                  small
                  kind="quiet"
                  onClick={() => pickThen({ kind: 'workflow', title: 'Which sub-workflow does this block run?', allowNew: true, onPick: (n) => editStep<'workflow'>(wf, step.id, (s, d) => ((s.workflow = n), syncWorkflowPorts(d, wf, s.id))) })}
                >
                  Change…
                </Button>
              ) : null}
            </Row>
            {stale && nestedPorts(doc, step.workflow) ? (
              <div className="fb-callout">
                The ports no longer match &quot;{nested?.name}&quot;.
                {!locked ? (
                  <Button small onClick={() => editStep<'workflow'>(wf, step.id, (_s, d) => syncWorkflowPorts(d, wf, step.id))}>
                    Update ports
                  </Button>
                ) : null}
              </div>
            ) : null}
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
            <Field label="Deliver">
              <TextArea rows={2} value={step.deliver ?? ''} placeholder="e.g. open a PR" onChange={(v) => editStep<'end'>(wf, step.id, (s) => (v ? (s.deliver = v) : delete s.deliver), 'deliver')} />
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
      <TextInput mono value={step.argumentHint ?? ''} placeholder="<ticket key or file>" onChange={(v) => editStep<'trigger'>(wf, step.id, (s) => (v ? (s.argumentHint = v) : delete s.argumentHint), 'arg')} />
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
                <TextInput mono value={step.command ?? ''} placeholder={step.id} onChange={(v) => editStep<'trigger'>(wf, step.id, (s) => (v ? (s.command = slugify(v)) : delete s.command), 'cmd')} />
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
              <Button small onClick={() => moveToOwnWorkflow(wf, [step.id])}>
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
  const ports = w ? workflowPorts(w, doc.library).get(step.id) : undefined;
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
      <Stepper ariaLabel="Time limit" min={1} max={7200} value={step.timeoutSeconds} placeholder="none" onChange={(v) => editStep<'script' | 'check'>(wf, step.id, (s) => prune(Object.assign(s, { timeoutSeconds: v })))} />
    </Field>
  );
  return {
    main: (
      <>
        <Row label="Script">
          <Chip kind="script" name={step.script} {...(def ? {} : { missing: true })} />
          {!locked ? (
            <Button small kind="quiet" onClick={() => pickThen({ kind: 'script', title: step.kind === 'check' ? 'Which script decides pass or fail?' : 'Which script runs?', allowNew: true, onPick: (n) => editStep<'script' | 'check'>(wf, step.id, (s) => (s.script = n)) })}>
              Change…
            </Button>
          ) : null}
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
function swapAgent(wf: Slug, step: AgentStep, to: Slug, made?: boolean): void {
  const lib = editor().getState().doc.library.agents;
  const was = lib.find((a) => a.name === step.agent);
  const now = lib.find((a) => a.name === to);
  const has = (a: typeof was) => new Set([...(a?.skills ?? []), ...(a?.rules ?? [])]);
  const before = has(was);
  const after = has(now);
  const lost = [...before].filter((x) => !after.has(x));
  const gained = [...after].filter((x) => !before.has(x));
  editStep<'agent'>(wf, step.id, (s, d) => {
    if (made && !d.library.agents.some((a) => a.name === to)) d.library.agents.push({ name: to, description: '', system: '', model: 'sonnet' });
    s.agent = to;
  });
  const parts = [made ? `New agent "${to}" runs "${step.name}"; its role is empty.` : `"${step.name}" now uses ${to}.`];
  if (lost.length) parts.push(`${list(lost)} came with ${step.agent} and ${lost.length > 1 ? 'are' : 'is'} no longer on this step.`);
  if (gained.length) parts.push(`${list(gained)} ${gained.length > 1 ? 'come' : 'comes'} with ${to}.`);
  editor().getState().toast(parts.join(' '), true);
}

/** "New agent": a name, inline, instead of a silent new-agent. */
function NewAgent({ wf, step, onClose }: { wf: Slug; step: AgentStep; onClose: () => void }) {
  const [name, setName] = useState('');
  const back = () => requestAnimationFrame(() => document.querySelector<HTMLElement>('.fb-inspector .x-change')?.focus());
  const done = () => {
    const taken = editor().getState().doc.library.agents.map((a) => a.name);
    const slug = name.trim() ? uniqueName(slugify(name, 'agent'), taken) : '';
    if (slug) swapAgent(wf, step, slug, true);
    onClose();
    back();
  };
  return (
    <form
      className="fb-newag"
      onSubmit={(e) => {
        e.preventDefault();
        done();
      }}
    >
      <input
        className="fb-input"
        autoFocus
        aria-label="Name of the new agent"
        placeholder="Name, e.g. reviewer"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
            back();
          }
        }}
      />
      <Button small type="submit" disabled={!name.trim()}>
        Create
      </Button>
      <Button
        small
        kind="quiet"
        onClick={() => {
          onClose();
          back();
        }}
      >
        Cancel
      </Button>
    </form>
  );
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
  return (
    <div className="fb-crits">
      <span className="x-l">Done when</span>
      {items.length ? (
        <ul>
          {items.map((d, i) => {
            const judge = d.judgedBy ? w.steps.find((s) => s.id === d.judgedBy) : undefined;
            const by = judge ? judge.name : d.judgedBy ? 'a missing block' : 'the agent itself';
            return (
              <li key={i}>
                {locked ? (
                  <Text>{d.text}</Text>
                ) : (
                  <TextInput value={d.text} placeholder="What must be true when it is done" ariaLabel={`Done when, criterion ${i + 1}`} onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen![i]!.text = v), `done${i}`)} />
                )}
                <div className="x-by">
                  checked by{' '}
                  {locked ? (
                    judge ? <StepChip step={judge} workflow={wf} /> : <span>{by}</span>
                  ) : (
                    <button
                      type="button"
                      className="fb-btn is-quiet is-small"
                      aria-label={`Checked by ${by}. Change the checker`}
                      onClick={() => pickThen({ kind: 'step', title: 'Which block checks this?', steps: judges, onPick: (id) => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen![i]!.judgedBy = id)) })}
                    >
                      {judge ? <TypeIcon kind={{ step: judge.kind }} size={14} /> : null}
                      {by}
                    </button>
                  )}
                  {!locked ? (
                    <button
                      type="button"
                      className="x-rm"
                      aria-label={`Remove criterion ${i + 1}`}
                      onClick={() => {
                        editStep<'agent'>(wf, step.id, (s) => prune(Object.assign(s, { doneWhen: s.doneWhen!.filter((_, j) => j !== i) })));
                        requestAnimationFrame(() => document.querySelector<HTMLElement>('.fb-inspector .fb-crits .fb-addt')?.focus());
                      }}
                    >
                      <Icon name="close" size={14} />
                    </button>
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
  const [making, setMaking] = useState(false);
  const agent = doc.library.agents.find((a) => a.name === step.agent);
  const comes = [...(agent?.skills ?? []).map((n) => ['skill', n] as const), ...(agent?.rules ?? []).map((n) => ['rule', n] as const)];
  return (
    <>
      <Row label="Agent">
        <Chip kind="agent" name={step.agent || 'none'} {...(agent ? {} : { missing: true })} />
        {!locked && !making ? (
          <>
            <Button small kind="quiet" className="x-change" onClick={() => pickThen({ kind: 'agent', title: 'Which agent runs this step?', exclude: [step.agent], onPick: (n) => swapAgent(wf, step, n) })}>
              Change…
            </Button>
            <Button small kind="quiet" onClick={() => setMaking(true)}>
              New agent
            </Button>
          </>
        ) : null}
      </Row>
      {making ? <NewAgent wf={wf} step={step} onClose={() => setMaking(false)} /> : null}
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

      <h3 className="fb-sech">This step adds</h3>
      {locked ? (
        step.task ? <Text>{step.task}</Text> : null
      ) : (
        <Field label="Task">
          <TextArea rows={4} value={step.task} placeholder="What this step does, in Markdown" onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (s.task = v), 'task')} />
        </Field>
      )}
      {step.skills?.length ? <SkillRules wf={wf} step={step} which="skills" /> : null}
      {step.rules?.length ? <SkillRules wf={wf} step={step} which="rules" /> : null}
      {step.doneWhen?.length ? <DoneWhen wf={wf} step={step} /> : null}
    </>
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
          {step.canAskHuman ? <Row label="Questions">Asks you directly</Row> : null}
        </>
      ) : (
        <>
          <Field label="Max turns">
            <Stepper ariaLabel="Max turns" min={1} max={500} value={step.limits?.maxTurns} placeholder={agent?.limits?.maxTurns ? String(agent.limits.maxTurns) : "agent's"} onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (v ? (s.limits = { maxTurns: v }) : delete s.limits))} />
          </Field>
          <label className="fb-check">
            <input type="checkbox" checked={!!step.canAskHuman} onChange={(e) => editStep<'agent'>(wf, step.id, (s) => (e.target.checked ? (s.canAskHuman = true) : delete s.canAskHuman))} />
            May ask you directly (otherwise its questions go to whoever started it)
          </label>
        </>
      )}
      {!locked || peers.length ? (
        <Row label="Peers">
          {peers.map((id) => {
            const p = w.steps.find((s) => s.id === id);
            return p ? (
              <span key={id} className="fb-rmchip">
                <StepChip step={p} workflow={wf} />
                {!locked ? (
                  <button type="button" className="x-rm" aria-label={`Remove ${p.name}`} onClick={() => setPeers(peers.filter((x) => x !== id))}>
                    <Icon name="close" size={14} />
                  </button>
                ) : null}
              </span>
            ) : null;
          })}
          {!locked ? (
            <AddButton onClick={() => pickThen({ kind: 'step', title: 'Which Agent step may it message without a connection?', steps: agentSteps, exclude: peers, onPick: (id) => setPeers([...peers, id]) })}>Add peer…</AddButton>
          ) : null}
        </Row>
      ) : null}
      <Fold title="Prompt">
        <PromptPreview doc={doc} step={step} />
      </Fold>
    </>
  );
}
