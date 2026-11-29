/**
 * The targets a harness compiles for, as toggles (Claude Code / Codex / Pi), writing
 * harness.targets. One component for every place that sets them (the Inspector, Compile preview).
 * Behind the ✎ Edit lock: locked, it shows the current choice and an "Edit to change" that opens
 * the draft; editing, each toggle changes the workflow at once. At least one stays on.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { editor, useEditor } from '../store/editor';
import { startEdit } from '../claude/draft';
import { TARGET_BLURB, TARGET_IDS, TARGET_NAME, targetIds, toggleTarget } from './targets';

export function TargetToggles({ doc, compact = false }: { doc: WorkflowFile; compact?: boolean }) {
  const editing = useEditor((s) => !!s.draft);
  const ids = targetIds(doc);
  return (
    <div className={`fb-targets${compact ? ' is-compact' : ''}`} role="group" aria-label="Targets">
      {TARGET_IDS.map((id) => {
        const checked = ids.includes(id);
        const last = checked && ids.length === 1;
        return (
          <label key={id} className={`fb-tchip${checked ? ' is-on' : ''}${editing ? '' : ' is-ro'}`} title={!editing ? `${TARGET_NAME[id]}: ${checked ? 'on' : 'off'}. Press Edit to change the targets.` : last ? 'At least one target stays on' : TARGET_BLURB[id]}>
            <input type="checkbox" checked={checked} disabled={!editing || last} onChange={(e) => editor().getState().edit((d) => toggleTarget(d, id, e.target.checked))} />
            {TARGET_NAME[id]}
          </label>
        );
      })}
      {!editing ? (
        <button type="button" className="fb-link x-tedit" onClick={startEdit} title="Open a draft to change the targets (and anything else); Update workflow keeps it">
          ✎ Edit to change
        </button>
      ) : null}
    </div>
  );
}
