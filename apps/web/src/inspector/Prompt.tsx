/**
 * Prompt preview of an Agent step: read-only, each section tagged with where it comes from
 * (Library agent, rules, this block). The exact compiled text is the Compile preview's job
 * (T09); this shows the parts in order so an author sees what the agent will read.
 */
import type { AgentStep, WorkflowFile } from '@flowbench/schema';
import { Chip } from '../ui/Chip';
import { STEP } from '../ui/types';

interface Part {
  from: { kind: 'agent' | 'rule' | 'step'; name: string };
  title: string;
  text: string;
}

export function promptParts(doc: WorkflowFile, s: AgentStep): Part[] {
  const a = doc.library.agents.find((x) => x.name === s.agent);
  const parts: Part[] = [];
  if (a) parts.push({ from: { kind: 'agent', name: a.name }, title: 'Role prompt', text: a.system });
  const ruleNames = new Set([...(a?.rules ?? []), ...(s.rules ?? [])]);
  for (const r of doc.library.rules) if (r.appliesTo === '*' || (Array.isArray(r.appliesTo) && r.appliesTo.includes(s.agent))) ruleNames.add(r.name);
  for (const n of ruleNames) {
    const r = doc.library.rules.find((x) => x.name === n);
    if (r) parts.push({ from: { kind: 'rule', name: r.name }, title: 'Rule', text: r.text });
  }
  if (s.task) parts.push({ from: { kind: 'step', name: s.name }, title: `Your task in "${s.name}"`, text: s.task });
  if (s.doneWhen?.length) parts.push({ from: { kind: 'step', name: s.name }, title: 'Done when', text: s.doneWhen.map((d) => `- ${d.text}`).join('\n') });
  return parts;
}

export function PromptPreview({ doc, step }: { doc: WorkflowFile; step: AgentStep }) {
  const parts = promptParts(doc, step);
  return (
    <ol className="fb-prompt">
      {parts.map((p, i) => (
        <li key={i}>
          <div className="x-src">
            {p.from.kind === 'step' ? <span className="fb-chip is-static"><span className="x-g" style={{ color: STEP.agent.hue }} aria-hidden>{STEP.agent.glyph}</span><span className="x-t">This step</span></span> : <Chip kind={p.from.kind} name={p.from.name} />}
            <span className="x-title">{p.title}</span>
          </div>
          <pre>{p.text.trim() || '(empty)'}</pre>
        </li>
      ))}
    </ol>
  );
}
