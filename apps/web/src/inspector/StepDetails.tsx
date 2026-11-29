/** Details of one block, per kind (docs/03 §3.2). References are chips + pickers. */
import { downstreamOf, buildGraph } from '@flowbench/core';
import type { AgentStep, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { editor } from '../store/editor';
import { nestedPorts, syncWorkflowPorts, wfOf, workflowPortsStale } from '../store/ops';
import { workflowHref } from '../store/route';
import { Chip, StepChip } from '../ui/Chip';
import { Button, Field, Fold, ReadOnly, Section, Segmented, Stepper, TagInput, TextArea, TextInput } from '../ui/controls';
import { slugify, workflowUsers } from '../store/ops';
import { AddButton, ChipRow, editStep, prune, RemovableChip } from './common';
import { PortsEditor } from './Ports';
import { moveToOwnWorkflow } from '../store/split';
import { PromptPreview } from './Prompt';

export function StepDetails({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Step }) {
  return (
    <>
      <Field label="Name">
        <TextInput value={step.name} ariaLabel="Block name" onChange={(v) => editStep(wf, step.id, (s) => (s.name = v), 'name')} />
      </Field>
      <ReadOnly label="Id" hint="Fixed once created: used in file names and counters.">
        <code>{step.id}</code>
      </ReadOnly>
      <KindDetails doc={doc} wf={wf} step={step} />
      <Section title={step.kind === 'gate' ? 'Takes in · decides' : 'Inputs · outputs'}>
        <PortsEditor doc={doc} wf={wf} step={step} />
      </Section>
      <Field label="Description">
        <TextArea rows={2} value={step.description ?? ''} placeholder="Optional note for people reading the workflow" onChange={(v) => editStep(wf, step.id, (s) => (v ? (s.description = v) : delete s.description), 'desc')} />
      </Field>
    </>
  );
}

function KindDetails({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Step }) {
  switch (step.kind) {
    case 'agent':
      return <AgentDetails doc={doc} wf={wf} step={step} />;
    case 'trigger':
      return (
        <Section title="Starts">
          <Field label="When">
            <Segmented
              label="When it starts"
              value={step.on}
              onChange={(on) => editStep<'trigger'>(wf, step.id, (s) => (s.on = on))}
              options={[
                { value: 'manual', label: 'Command' },
                { value: 'schedule', label: 'Schedule' },
                { value: 'event', label: 'Event' },
                ...(wf === doc.root ? [] : [{ value: 'called' as const, label: 'Only as a block' }]),
              ]}
            />
          </Field>
          {(() => {
            const users = workflowUsers(doc, wf);
            if (!users.length) return step.on === 'called' ? <p className="fb-note">Nothing uses this sub-workflow yet, so it never runs. Use it as a block in a workflow, or let people start it.</p> : null;
            const where = [...new Set(users.map((u) => doc.workflows.find((w) => w.id === u.workflow)?.name ?? u.workflow))].join(', ');
            return <p className="fb-note">{step.on === 'called' ? `Runs as a block in ${where}: the block starts it.` : `Also runs as a block in ${where}. There the block starts it instead of this Trigger; nothing else changes.`}</p>;
          })()}
          {(wfOf(doc, wf)?.steps.filter((x) => x.kind === 'trigger').length ?? 0) > 1 ? (
            <div className="fb-callout">
              This workflow has more than one Trigger; a workflow starts at one.{' '}
              <Button small onClick={() => moveToOwnWorkflow(wf, [step.id])} title="This Trigger and the blocks only it reaches become their own workflow; the slash command stays">
                Move this one to its own workflow
              </Button>
            </div>
          ) : null}
          {step.on !== 'called' ? (
            <>
              <Field label="Slash command" hint={`Run as /${step.command ?? step.id}`}>
                <TextInput mono value={step.command ?? ''} placeholder={step.id} onChange={(v) => editStep<'trigger'>(wf, step.id, (s) => (v ? (s.command = slugify(v)) : delete s.command), 'cmd')} />
              </Field>
              <Field label="Argument hint">
                <TextInput mono value={step.argumentHint ?? ''} placeholder="<ticket key or file>" onChange={(v) => editStep<'trigger'>(wf, step.id, (s) => (v ? (s.argumentHint = v) : delete s.argumentHint), 'arg')} />
              </Field>
            </>
          ) : null}
        </Section>
      );
    case 'script':
    case 'check':
      return (
        <Section title={step.kind === 'check' ? 'Decides pass or fail' : 'Runs'}>
          <ChipRow>
            <Chip kind="script" name={step.script} {...(doc.library.scripts.some((x) => x.name === step.script) ? {} : { missing: true })} />
            <Button small kind="ghost" onClick={() => editor().getState().pick({ kind: 'script', title: 'Which script runs?', allowNew: true, onPick: (n) => editStep<'script' | 'check'>(wf, step.id, (s) => (s.script = n)) })}>
              Swap
            </Button>
          </ChipRow>
          <Field label="Arguments" hint="Use {{in.port}} or {{out.port}} for an artifact's path.">
            <TagInput mono values={step.args ?? []} onChange={(v) => editStep<'script' | 'check'>(wf, step.id, (s) => prune(Object.assign(s, { args: v })))} />
          </Field>
          <Field label="Time limit (seconds)">
            <Stepper ariaLabel="Time limit" min={1} max={7200} value={step.timeoutSeconds} placeholder="none" onChange={(v) => editStep<'script' | 'check'>(wf, step.id, (s) => prune(Object.assign(s, { timeoutSeconds: v })))} />
          </Field>
        </Section>
      );
    case 'gate':
      return (
        <Section title="Asks a person">
          <Field label="Question">
            <TextArea rows={2} value={step.question} onChange={(v) => editStep<'gate'>(wf, step.id, (s) => (s.question = v), 'q')} />
          </Field>
          <Field label="Decisions" hint="Each decision is an output; wire each one once.">
            <TagInput mono values={step.decisions ?? ['approve', 'reject']} clean={(v) => slugify(v)} onChange={(v) => editStep<'gate'>(wf, step.id, (s) => (s.decisions = v))} />
          </Field>
          <Field label="Who decides">
            <TagInput values={step.approvers ?? []} placeholder="Whoever runs it" onChange={(v) => editStep<'gate'>(wf, step.id, (s) => prune(Object.assign(s, { approvers: v })))} />
          </Field>
        </Section>
      );
    case 'workflow': {
      const nested = wfOf(doc, step.workflow);
      const stale = workflowPortsStale(doc, step);
      return (
        <Section title="Runs workflow">
          <ChipRow>
            <Chip kind="workflow" name={nested?.name ?? step.workflow} id={step.workflow} {...(nested ? {} : { missing: true })} />
            <Button small kind="ghost" onClick={() => editor().getState().pick({ kind: 'workflow', title: 'Which workflow does this block run?', allowNew: true, onPick: (n) => editStep<'workflow'>(wf, step.id, (s, d) => ((s.workflow = n), syncWorkflowPorts(d, wf, s.id))) })}>
              Swap
            </Button>
            {nested ? (
              <a className="fb-btn is-small" href={workflowHref(nested.id)}>
                Open ›
              </a>
            ) : null}
          </ChipRow>
          {stale && nestedPorts(doc, step.workflow) ? (
            <div className="fb-callout">
              The ports no longer match "{nested?.name}".{' '}
              <Button small onClick={() => editStep<'workflow'>(wf, step.id, (_s, d) => syncWorkflowPorts(d, wf, step.id))}>
                Update ports
              </Button>
            </div>
          ) : null}
        </Section>
      );
    }
    case 'end':
      return (
        <Section title="Finishes">
          <Field label="Result">
            <Segmented
              label="Result"
              value={step.result ?? 'success'}
              onChange={(r) => editStep<'end'>(wf, step.id, (s) => (r === 'success' ? delete s.result : (s.result = r)))}
              options={[
                { value: 'success', label: 'Success' },
                { value: 'failure', label: 'Failure' },
                { value: 'cancelled', label: 'Cancelled' },
              ]}
            />
          </Field>
          <Field label="Deliver">
            <TextArea rows={2} value={step.deliver ?? ''} placeholder="What to do with the inputs, e.g. open a PR" onChange={(v) => editStep<'end'>(wf, step.id, (s) => (v ? (s.deliver = v) : delete s.deliver), 'deliver')} />
          </Field>
        </Section>
      );
  }
}

function AgentDetails({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: AgentStep }) {
  const agent = doc.library.agents.find((a) => a.name === step.agent);
  const w = wfOf(doc, wf)!;
  const pick = editor().getState().pick;
  const judges = (() => {
    const after = downstreamOf(buildGraph(w), step.id);
    return w.steps.filter((s) => (s.kind === 'check' || s.kind === 'gate') && after.has(s.id)).map((s) => s.id);
  })();
  const agentSteps = w.steps.filter((s) => s.kind === 'agent' && s.id !== step.id).map((s) => s.id);
  const setList = (key: 'skills' | 'rules' | 'peers', v: Slug[]) => editStep<'agent'>(wf, step.id, (s) => prune(Object.assign(s, { [key]: v })));
  return (
    <>
      <Section title="Agent">
        <ChipRow>
          <Chip kind="agent" name={step.agent} {...(agent ? {} : { missing: true })} />
          <Button small kind="ghost" onClick={() => pick({ kind: 'agent', title: 'Which agent runs this step?', allowNew: true, onPick: (n) => editStep<'agent'>(wf, step.id, (s) => (s.agent = n)) })}>
            Swap
          </Button>
        </ChipRow>
        {agent?.description ? <p className="fb-note">{agent.description}</p> : null}
      </Section>

      <Section title="Uses">
        <div className="fb-uses">
          <span className="x-l">Skills</span>
          <ChipRow>
            {(agent?.skills ?? []).map((n) => (
              <Chip key={n} kind="skill" name={n} title={`Skill ${n} · from agent ${step.agent}`} />
            ))}
            {(step.skills ?? []).map((n) => (
              <RemovableChip key={n} kind="skill" name={n} added onRemove={() => setList('skills', (step.skills ?? []).filter((x) => x !== n))} />
            ))}
            <AddButton onClick={() => pick({ kind: 'skill', title: 'Add a skill to this step', exclude: [...(agent?.skills ?? []), ...(step.skills ?? [])], onPick: (n) => setList('skills', [...(step.skills ?? []), n]) })}>Skill</AddButton>
          </ChipRow>
          <span className="x-l">Rules</span>
          <ChipRow>
            {(agent?.rules ?? []).map((n) => (
              <Chip key={n} kind="rule" name={n} title={`Rules ${n} · from agent ${step.agent}`} />
            ))}
            {(step.rules ?? []).map((n) => (
              <RemovableChip key={n} kind="rule" name={n} added onRemove={() => setList('rules', (step.rules ?? []).filter((x) => x !== n))} />
            ))}
            <AddButton onClick={() => pick({ kind: 'rule', title: 'Add rules to this step', exclude: [...(agent?.rules ?? []), ...(step.rules ?? [])], onPick: (n) => setList('rules', [...(step.rules ?? []), n]) })}>Rules</AddButton>
          </ChipRow>
          <p className="fb-note">Chips marked + are added by this step; the others come with the agent.</p>
        </div>
      </Section>

      <Section title="Task">
        <TextArea rows={5} value={step.task} placeholder="What this step does, in Markdown" onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (s.task = v), 'task')} />
      </Section>

      <Section title="Done when · judged by">
        <ul className="fb-done">
          {(step.doneWhen ?? []).map((d, i) => {
            const judge = d.judgedBy ? w.steps.find((s) => s.id === d.judgedBy) : undefined;
            return (
              <li key={i}>
                <TextInput value={d.text} ariaLabel={`Criterion ${i + 1}`} onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen![i]!.text = v), `done${i}`)} />
                <div className="x-judge">
                  <span className="x-l">judged by</span>
                  {judge ? <StepChip step={judge} workflow={wf} /> : d.judgedBy ? <span className="x-none">missing "{d.judgedBy}"</span> : <span className="x-none">the agent itself</span>}
                  <button type="button" className="fb-link" onClick={() => pick({ kind: 'step', title: 'Who checks this?', steps: judges, onPick: (id) => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen![i]!.judgedBy = id)) })}>
                    {judge ? 'Change' : 'Pick'}
                  </button>
                  <button type="button" className="fb-x" aria-label="Remove criterion" onClick={() => editStep<'agent'>(wf, step.id, (s) => prune(Object.assign(s, { doneWhen: s.doneWhen!.filter((_, j) => j !== i) })))}>
                    ×
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <AddButton onClick={() => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen = [...(s.doneWhen ?? []), { text: 'New criterion' }]))}>Criterion</AddButton>
      </Section>

      <Fold title="Limits, peers, questions">
        <Field label="Max turns" hint={agent?.limits?.maxTurns ? `The agent's own limit is ${agent.limits.maxTurns}.` : undefined}>
          <Stepper ariaLabel="Max turns" min={1} max={500} value={step.limits?.maxTurns} placeholder="agent's" onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (v ? (s.limits = { maxTurns: v }) : delete s.limits))} />
        </Field>
        <label className="fb-check">
          <input type="checkbox" checked={!!step.canAskHuman} onChange={(e) => editStep<'agent'>(wf, step.id, (s) => (e.target.checked ? (s.canAskHuman = true) : delete s.canAskHuman))} />
          May ask you directly (otherwise its questions go to whoever started it)
        </label>
        <div className="fb-uses">
          <span className="x-l">Peers</span>
          <ChipRow>
            {(step.peers ?? []).map((id) => {
              const p = w.steps.find((s) => s.id === id);
              return p ? (
                <span key={id} className="fb-chipx">
                  <StepChip step={p} workflow={wf} />
                  <button type="button" aria-label={`Remove ${p.name}`} onClick={() => setList('peers', (step.peers ?? []).filter((x) => x !== id))}>
                    ×
                  </button>
                </span>
              ) : null;
            })}
            <AddButton onClick={() => pick({ kind: 'step', title: 'Who may it message without a wire?', steps: agentSteps, exclude: step.peers ?? [], onPick: (id) => setList('peers', [...(step.peers ?? []), id]) })}>Peer</AddButton>
          </ChipRow>
        </div>
      </Fold>

      <Fold title="Prompt preview" meta="read-only">
        <PromptPreview doc={doc} step={step} />
      </Fold>
    </>
  );
}
