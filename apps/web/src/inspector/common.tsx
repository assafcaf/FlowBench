/** Inspector helpers: edit one step as one undo step, removable chips, pick buttons. */
import type { Slug, Step, WorkflowFile } from '@flowbench/schema';
import type { ReactNode } from 'react';
import { editor } from '../store/editor';
import { stepOf } from '../store/ops';
import { Chip, type ChipProps } from '../ui/Chip';

/** Edits the step `id` of workflow `wf`; edits with the same `key` fold while typing. */
export function editStep<K extends Step['kind']>(wf: Slug, id: Slug, fn: (s: Extract<Step, { kind: K }>, doc: WorkflowFile) => void, key?: string): void {
  editor()
    .getState()
    .edit((d) => {
      const s = stepOf(d, wf, id);
      if (s) fn(s as Extract<Step, { kind: K }>, d);
    }, key && `${wf}/${id}/${key}`);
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

export function AddButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="fb-add" onClick={onClick}>
      + {children}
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
