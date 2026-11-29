/** Inspector helpers: edit one step as one undo step, removable chips, add buttons. */
import type { Slug, Step, WorkflowFile } from '@flowbench/schema';
import type { ReactNode } from 'react';
import { editor, type PickerRequest } from '../store/editor';
import { stepOf } from '../store/ops';
import { Chip, type ChipProps } from '../ui/Chip';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';

/** Edits the step `id` of workflow `wf`; edits with the same `key` fold while typing. A write
 *  while locked opens the draft first (editThen): only explicit actions reach here then, because
 *  the locked panel's fields are read-only. */
export function editStep<K extends Step['kind']>(wf: Slug, id: Slug, fn: (s: Extract<Step, { kind: K }>, doc: WorkflowFile) => void, key?: string): void {
  editThen(() =>
    editor()
      .getState()
      .edit((d) => {
        const s = stepOf(d, wf, id);
        if (s) fn(s as Extract<Step, { kind: K }>, d);
      }, key && `${wf}/${id}/${key}`),
  );
}

/** Any doc edit from the inspector (the same lock rule as editStep). */
export function editDoc(fn: (d: WorkflowFile) => void, key?: string): void {
  editThen(() => editor().getState().edit(fn, key));
}

/** Opens the shared Picker from a write button (opens the draft first while locked). */
export function pickThen(req: PickerRequest): void {
  editThen(() => editor().getState().pick(req));
}

/** A chip with a remove button beside it. */
export function RemovableChip({ onRemove, ...chip }: ChipProps & { onRemove: () => void }) {
  return (
    <span className="fb-chipx">
      <Chip {...chip} />
      <button type="button" aria-label={`Remove ${chip.name}`} title={`Remove ${chip.name}`} onClick={onRemove}>
        ×
      </button>
    </span>
  );
}

/** The one "+ Add" style: verb + noun, an ellipsis when it opens a picker ("Add skill…"). */
export function AddButton({ children, onClick, label }: { children: ReactNode; onClick: () => void; label?: string }) {
  return (
    <button type="button" className="fb-add" onClick={onClick} aria-label={label}>
      <span className="x-plus" aria-hidden>
        {ICON.add}
      </span>
      {children}
    </button>
  );
}

export function ChipRow({ children }: { children: ReactNode }) {
  return <div className="fb-chiprow">{children}</div>;
}

/** Without trailing undefined fields (keeps the saved JSON clean). */
export function prune<T extends object>(o: T): T {
  for (const k of Object.keys(o) as Array<keyof T>) if (o[k] === undefined || (Array.isArray(o[k]) && (o[k] as unknown[]).length === 0)) delete o[k];
  return o;
}
