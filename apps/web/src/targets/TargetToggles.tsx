/**
 * The targets a harness compiles for, as toggles (Claude Code / Codex / Pi), writing
 * harness.targets. The one place that sets them is the Project page; Compile only filters which
 * target's files it shows. Plain checkboxes. A toggle is a write: pressed while the project is not being edited, it
 * opens a draft first (editThen) and then changes it. At least one stays on.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { editor } from '../store/editor';
import { editThen } from '../ui/editGate';
import './targets.css';
import { TARGET_IDS, TARGET_NAME, targetIds, toggleTarget } from './targets';

export function TargetToggles({ doc, compact = false }: { doc: WorkflowFile; compact?: boolean }) {
  const ids = targetIds(doc);
  return (
    <div className={`fb-targets fb-tchecks${compact ? ' is-compact' : ''}`} role="group" aria-label="Targets">
      {TARGET_IDS.map((id) => {
        const checked = ids.includes(id);
        const last = checked && ids.length === 1;
        return (
          <label key={id} className="fb-tcheck" title={last ? 'At least one target stays on' : undefined}>
            <input type="checkbox" checked={checked} disabled={last} onChange={(e) => {
              const on = e.target.checked;
              editThen(() => editor().getState().edit((d) => toggleTarget(d, id, on)));
            }} />
            {TARGET_NAME[id]}
          </label>
        );
      })}
    </div>
  );
}
