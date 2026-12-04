/**
 * The targets a harness compiles for, as toggles (Claude Code / Codex / Pi), writing
 * harness.targets. The one place that sets them is the Project page; Compile only filters which
 * target's files it shows. Plain checkboxes, shown only while the draft is open (the locked page lists the names). At least
 * one stays on.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { agentHarnesses } from '@flowbench/core';
import { editor } from '../store/editor';
import './targets.css';
import { TARGET_IDS, TARGET_NAME, targetIds, toggleTarget } from './targets';

export function TargetToggles({ doc, compact = false }: { doc: WorkflowFile; compact?: boolean }) {
  const ids = targetIds(doc);
  // a target an agent runs on is compiled whatever the list says (ADR-0043): it stays on while that agent does
  const byAgent = agentHarnesses(doc);
  return (
    <div className={`fb-targets fb-tchecks${compact ? ' is-compact' : ''}`} role="group" aria-label="Targets">
      {TARGET_IDS.map((id) => {
        const checked = ids.includes(id);
        const last = checked && ids.length === 1;
        const held = byAgent.includes(id);
        return (
          <label key={id} className="fb-tcheck" title={held ? `An agent runs on ${TARGET_NAME[id]}, so its files are compiled` : last ? 'At least one target stays on' : undefined}>
            <input type="checkbox" checked={checked} disabled={last || held} onChange={(e) => {
              const on = e.target.checked;
              editor().getState().edit((d) => toggleTarget(d, id, on));
            }} />
            {TARGET_NAME[id]}
          </label>
        );
      })}
    </div>
  );
}
