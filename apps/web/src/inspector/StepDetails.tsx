/**
 * Details of one block, per kind (docs/03 §3.2). References are linked chips + pickers; the
 * buttons say their outcome ("Change agent…", "Add skill…"). An Agent step shows the Library agent
 * it uses as a definition card (open it, change it) and, apart, what this step adds on top
 * (Figma main component vs instance). Internal fields sit under a folded "Advanced".
 */
import { buildGraph, downstreamOf, workflowPorts } from '@flowbench/core';
import type { AgentStep, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { nestedPorts, slugify, syncWorkflowPorts, wfOf, workflowPortsStale, workflowUsers } from '../store/ops';
import { entityHref, workflowHref } from '../store/route';
import { moveToOwnWorkflow } from '../store/split';
import { Chip, StepChip, Token } from '../ui/Chip';
import { Button, Field, Fold, ReadOnly, Section, Segmented, Stepper, TagInput, TextArea, TextInput } from '../ui/controls';
import { ICON } from '../ui/icons';
import { AddButton, ChipRow, editStep, pickThen, prune, RemovableChip } from './common';
import { PortsEditor } from './Ports';
import { PromptPreview } from './Prompt';

export function StepDetails({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Step }) {
  return (
    <>
      <div className="x-name">
        <Field label="Name">
          <TextInput value={step.name} ariaLabel="Block name" onChange={(v) => editStep(wf, step.id, (s) => (s.name = v), 'name')} />
        </Field>
      </div>
      <KindDetails doc={doc} wf={wf} step={step} />
      <Section title={step.kind === 'gate' ? 'Takes in · decides' : 'Inputs and outputs'}>
        <PortsEditor doc={doc} wf={wf} step={step} />
      </Section>
      <Fold title="Note and file name">
        <Field label="Note for people reading the workflow">
          <TextArea rows={2} value={step.description ?? ''} placeholder="Optional" onChange={(v) => editStep(wf, step.id, (s) => (v ? (s.description = v) : delete s.description), 'desc')} />
        </Field>
        <ReadOnly label="File name" hint="Set when the block was made; job files and run counters use it.">
          <code>{step.id}</code>
        </ReadOnly>
      </Fold>
    </>
  );
}

function KindDetails({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Step }) {
  switch (step.kind) {
    case 'agent':
      return <AgentDetails doc={doc} wf={wf} step={step} />;
    case 'trigger': {
      const users = workflowUsers(doc, wf);
      const where = [...new Set(users.map((u) => doc.workflows.find((w) => w.id === u.workflow)?.name ?? u.workflow))].join(', ');
      return (
        <Section title="Starts">
          <Field label="How it starts">
            <Segmented
              label="How it starts"
              value={step.on}
              onChange={(on) => editStep<'trigger'>(wf, step.id, (s) => (s.on = on))}
              options={[
                { value: 'manual', label: 'Command' },
                { value: 'schedule', label: 'Schedule' },
                { value: 'event', label: 'Event' },
                ...(wf === doc.root ? [] : [{ value: 'called' as const, label: 'Inside another workflow' }]),
              ]}
            />
          </Field>
          {!users.length ? (
            step.on === 'called' ? <p className="fb-note">No workflow uses this sub-workflow yet, so it never runs. Add it as a block to a workflow, or let people start it.</p> : null
          ) : (
            <p className="fb-note">{step.on === 'called' ? `Runs as a block in ${where}: that block starts it.` : `Also runs as a block in ${where}. There the block starts it instead of this Trigger; nothing else changes.`}</p>
          )}
          {(wfOf(doc, wf)?.steps.filter((x) => x.kind === 'trigger').length ?? 0) > 1 ? (
            <div className="fb-callout">
              This workflow has more than one Trigger; a workflow starts at one.{' '}
              <Button small onClick={() => moveToOwnWorkflow(wf, [step.id])}>
                Move this one to its own workflow
              </Button>
            </div>
          ) : null}
          {step.on !== 'called' ? (
            <>
              <Field label="Slash command" hint={`People start it with /${step.command ?? step.id}`}>
                <TextInput mono value={step.command ?? ''} placeholder={step.id} onChange={(v) => editStep<'trigger'>(wf, step.id, (s) => (v ? (s.command = slugify(v)) : delete s.command), 'cmd')} />
              </Field>
              <Field label="What to type after the command" hint="Shown as a hint, e.g. a ticket key or a file.">
                <TextInput mono value={step.argumentHint ?? ''} placeholder="<ticket key or file>" onChange={(v) => editStep<'trigger'>(wf, step.id, (s) => (v ? (s.argumentHint = v) : delete s.argumentHint), 'arg')} />
              </Field>
            </>
          ) : null}
        </Section>
      );
    }
    case 'script':
    case 'check':
      return <ScriptDetails doc={doc} wf={wf} step={step} />;
    case 'gate':
      return (
        <Section title="Asks a person">
          <Field label="Question">
            <TextArea rows={2} value={step.question} onChange={(v) => editStep<'gate'>(wf, step.id, (s) => (s.question = v), 'q')} />
          </Field>
          <Field label="Decisions" hint="Each decision is an output; connect each one once.">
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
        <section className="fb-def" aria-label="Sub-workflow">
          <div className="x-top">
            <span className="x-l">Sub-workflow</span>
            {nested ? (
              <a className="fb-link" href={workflowHref(nested.id)}>
                Open sub-workflow →
              </a>
            ) : null}
          </div>
          <ChipRow>
            <Chip kind="workflow" name={nested?.name ?? step.workflow} id={step.workflow} {...(nested ? {} : { missing: true })} />
          </ChipRow>
          {nested?.description ? <p className="fb-note">{nested.description}</p> : null}
          {stale && nestedPorts(doc, step.workflow) ? (
            <div className="fb-callout">
              The ports no longer match &quot;{nested?.name}&quot;.{' '}
              <Button small onClick={() => editStep<'workflow'>(wf, step.id, (_s, d) => syncWorkflowPorts(d, wf, step.id))}>
                Update ports
              </Button>
            </div>
          ) : null}
          <div className="x-acts">
            <Button small onClick={() => pickThen({ kind: 'workflow', title: 'Which sub-workflow does this block run?', allowNew: true, onPick: (n) => editStep<'workflow'>(wf, step.id, (s, d) => ((s.workflow = n), syncWorkflowPorts(d, wf, s.id))) })}>
              Change sub-workflow…
            </Button>
          </div>
        </section>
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

function ScriptDetails({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: Extract<Step, { kind: 'script' | 'check' }> }) {
  const w = wfOf(doc, wf);
  const ports = w ? workflowPorts(w, doc.library).get(step.id) : undefined;
  const args = step.args ?? [];
  const refs = [...(ports?.inputs ?? []).map((p) => ({ ref: `{{in.${p.name}}}`, label: p.name, dir: 'input' })), ...(ports?.outputs ?? []).filter((p) => step.kind === 'script' || p.name !== 'pass').map((p) => ({ ref: `{{out.${p.name}}}`, label: p.name, dir: 'output' }))].filter((r) => !args.includes(r.ref));
  const def = doc.library.scripts.find((x) => x.name === step.script);
  return (
    <>
      <section className="fb-def" aria-label="Library script">
        <div className="x-top">
          <span className="x-l">{step.kind === 'check' ? 'Library script · decides pass or fail' : 'Library script'}</span>
          {def ? (
            <a className="fb-link" href={entityHref('script', step.script)}>
              Open script →
            </a>
          ) : null}
        </div>
        <ChipRow>
          <Chip kind="script" name={step.script} {...(def ? {} : { missing: true })} />
        </ChipRow>
        {def?.description ? <p className="fb-note">{def.description}</p> : null}
        <div className="x-acts">
          <Button small onClick={() => pickThen({ kind: 'script', title: step.kind === 'check' ? 'Which script decides pass or fail?' : 'Which script runs?', allowNew: true, onPick: (n) => editStep<'script' | 'check'>(wf, step.id, (s) => (s.script = n)) })}>
            Change script…
          </Button>
        </div>
      </section>
      <Section title="This step adds">
        <Field label="Arguments" hint="Type a value and press Enter, or add a file below.">
          <TagInput mono values={args} onChange={(v) => editStep<'script' | 'check'>(wf, step.id, (s) => prune(Object.assign(s, { args: v })))} />
        </Field>
        {refs.length ? (
          <div className="fb-argrefs">
            {refs.map((r) => (
              <AddButton key={r.ref} label={`Add the path of ${r.dir} ${r.label} as an argument`} onClick={() => editStep<'script' | 'check'>(wf, step.id, (s) => (s.args = [...(s.args ?? []), r.ref]))}>
                Path of {r.label} <span className="x-dim">({r.dir})</span>
              </AddButton>
            ))}
          </div>
        ) : null}
        <Field label="Time limit (seconds)">
          <Stepper ariaLabel="Time limit" min={1} max={7200} value={step.timeoutSeconds} placeholder="none" onChange={(v) => editStep<'script' | 'check'>(wf, step.id, (s) => prune(Object.assign(s, { timeoutSeconds: v })))} />
        </Field>
      </Section>
    </>
  );
}

function AgentDetails({ doc, wf, step }: { doc: WorkflowFile; wf: Slug; step: AgentStep }) {
  const agent = doc.library.agents.find((a) => a.name === step.agent);
  const w = wfOf(doc, wf)!;
  const judges = (() => {
    const after = downstreamOf(buildGraph(w), step.id);
    return w.steps.filter((s) => (s.kind === 'check' || s.kind === 'gate') && after.has(s.id)).map((s) => s.id);
  })();
  const agentSteps = w.steps.filter((s) => s.kind === 'agent' && s.id !== step.id).map((s) => s.id);
  const setList = (key: 'skills' | 'rules' | 'peers', v: Slug[]) => editStep<'agent'>(wf, step.id, (s) => prune(Object.assign(s, { [key]: v })));
  const own = { skills: agent?.skills ?? [], rules: agent?.rules ?? [] };
  return (
    <>
      <section className="fb-def" aria-label="Library agent">
        <div className="x-top">
          <span className="x-l">Library agent</span>
          {agent ? (
            <a className="fb-link" href={entityHref('agent', step.agent)}>
              Open agent →
            </a>
          ) : null}
        </div>
        <ChipRow>
          <Chip kind="agent" name={step.agent || 'none'} {...(agent ? {} : { missing: true })} />
          {agent?.model ? <Token>{agent.model}</Token> : null}
        </ChipRow>
        {agent?.description ? <p className="fb-note">{agent.description}</p> : !agent ? <p className="x-prob is-err">This agent is not in the Library. Change it, or make it in the Library.</p> : null}
        {own.skills.length || own.rules.length ? (
          <div className="x-comes">
            <span className="x-l">Comes with</span>
            <ChipRow>
              {own.skills.map((n) => (
                <Chip key={n} kind="skill" name={n} title={`Skill ${n} · part of agent ${step.agent}`} />
              ))}
              {own.rules.map((n) => (
                <Chip key={n} kind="rule" name={n} title={`Rule ${n} · part of agent ${step.agent}`} />
              ))}
            </ChipRow>
          </div>
        ) : null}
        <div className="x-acts">
          <Button small onClick={() => pickThen({ kind: 'agent', title: 'Which agent runs this step?', allowNew: true, onPick: (n) => editStep<'agent'>(wf, step.id, (s) => (s.agent = n)) })}>
            Change agent…
          </Button>
        </div>
      </section>

      <Section title="This step adds">
        <Field label="Task">
          <TextArea rows={5} value={step.task} placeholder="What this step does, in Markdown" onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (s.task = v), 'task')} />
        </Field>
        <div className="fb-adds">
          <span className="x-l">Skills</span>
          <ChipRow>
            {(step.skills ?? []).map((n) => (
              <RemovableChip key={n} kind="skill" name={n} added onRemove={() => setList('skills', (step.skills ?? []).filter((x) => x !== n))} />
            ))}
            <AddButton onClick={() => pickThen({ kind: 'skill', title: 'Add a skill to this step', exclude: [...own.skills, ...(step.skills ?? [])], onPick: (n) => setList('skills', [...(step.skills ?? []), n]) })}>Add skill…</AddButton>
          </ChipRow>
          <span className="x-l">Rules</span>
          <ChipRow>
            {(step.rules ?? []).map((n) => (
              <RemovableChip key={n} kind="rule" name={n} added onRemove={() => setList('rules', (step.rules ?? []).filter((x) => x !== n))} />
            ))}
            <AddButton onClick={() => pickThen({ kind: 'rule', title: 'Add a rule to this step', exclude: [...own.rules, ...(step.rules ?? [])], onPick: (n) => setList('rules', [...(step.rules ?? []), n]) })}>Add rule…</AddButton>
          </ChipRow>
        </div>

        <h4 className="fb-subh">Done when · checked by</h4>
        <ul className="fb-done">
          {(step.doneWhen ?? []).map((d, i) => {
            const judge = d.judgedBy ? w.steps.find((s) => s.id === d.judgedBy) : undefined;
            return (
              <li key={i}>
                <TextInput value={d.text} placeholder="What must be true when it is done" ariaLabel={`Done when, criterion ${i + 1}`} onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen![i]!.text = v), `done${i}`)} />
                <div className="x-judge">
                  <span className="x-l">checked by</span>
                  {judge ? <StepChip step={judge} workflow={wf} /> : d.judgedBy ? <span className="x-none">missing block</span> : <span className="x-none">the agent itself</span>}
                  <button
                    type="button"
                    className="fb-link"
                    onClick={() => pickThen({ kind: 'step', title: 'Which block checks this?', steps: judges, onPick: (id) => editStep<'agent'>(wf, step.id, (s) => (s.doneWhen![i]!.judgedBy = id)) })}
                  >
                    {judge ? 'Change checker…' : 'Pick a checker…'}
                  </button>
                  <button type="button" className="fb-x" aria-label={`Remove criterion ${i + 1}`} onClick={() => editStep<'agent'>(wf, step.id, (s) => prune(Object.assign(s, { doneWhen: s.doneWhen!.filter((_, j) => j !== i) })))}>
                    {ICON.close}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <AddButton
          onClick={() => {
            editStep<'agent'>(wf, step.id, (s) => (s.doneWhen = [...(s.doneWhen ?? []), { text: '' }]));
            requestAnimationFrame(() => {
              const all = document.querySelectorAll<HTMLInputElement>('.fb-inspector .fb-done li input');
              all[all.length - 1]?.focus();
            });
          }}
        >
          Add criterion
        </AddButton>
      </Section>

      <Fold title="Limits, peers, questions">
        <Field label="Max turns" hint={agent?.limits?.maxTurns ? `The agent's own limit is ${agent.limits.maxTurns}.` : 'Empty uses the agent’s limit.'}>
          <Stepper ariaLabel="Max turns" min={1} max={500} value={step.limits?.maxTurns} placeholder="agent's" onChange={(v) => editStep<'agent'>(wf, step.id, (s) => (v ? (s.limits = { maxTurns: v }) : delete s.limits))} />
        </Field>
        <label className="fb-check">
          <input type="checkbox" checked={!!step.canAskHuman} onChange={(e) => editStep<'agent'>(wf, step.id, (s) => (e.target.checked ? (s.canAskHuman = true) : delete s.canAskHuman))} />
          May ask you directly (otherwise its questions go to whoever started it)
        </label>
        <div className="fb-adds">
          <span className="x-l">Peers</span>
          <ChipRow>
            {(step.peers ?? []).map((id) => {
              const p = w.steps.find((s) => s.id === id);
              return p ? (
                <span key={id} className="fb-chipx">
                  <StepChip step={p} workflow={wf} />
                  <button type="button" aria-label={`Remove ${p.name}`} onClick={() => setList('peers', (step.peers ?? []).filter((x) => x !== id))}>
                    {ICON.close}
                  </button>
                </span>
              ) : null;
            })}
            <AddButton onClick={() => pickThen({ kind: 'step', title: 'Which Agent step may it message without a connection?', steps: agentSteps, exclude: step.peers ?? [], onPick: (id) => setList('peers', [...(step.peers ?? []), id]) })}>Add peer…</AddButton>
          </ChipRow>
        </div>
      </Fold>

      <Fold title="Prompt preview" meta="read-only">
        <PromptPreview doc={doc} step={step} />
      </Fold>
    </>
  );
}
