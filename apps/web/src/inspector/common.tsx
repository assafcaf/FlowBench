/** Inspector helpers: the lock as a context, one undo step per edit, rows, removable chips, add buttons. */
import type { Slug, Step, WorkflowFile } from '@flowbench/schema';
import { createContext, useContext, type ReactNode } from 'react';
import { editor, type PickerRequest } from '../store/editor';
import { stepOf } from '../store/ops';
import { Chip, type ChipProps } from '../ui/Chip';
import { editThen } from '../ui/editGate';
import { Icon } from '../ui/Icon';

/** True while the project is view only: the panel renders values as text and offers no writes. */
export const LockedCtx = createContext(false);
export const useLocked = (): boolean => useContext(LockedCtx);

/** Edits the step `id` of workflow `wf`; edits with the same `key` fold while typing. */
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

/** Any doc edit from the inspector. */
export function editDoc(fn: (d: WorkflowFile) => void, key?: string): void {
  editThen(() => editor().getState().edit(fn, key));
}

/** Opens the shared Picker. */
export function pickThen(req: PickerRequest): void {
  editThen(() => editor().getState().pick(req));
}

/** A chip with a remove button that shows on hover or focus. */
export function RemovableChip({ onRemove, ...chip }: ChipProps & { onRemove: () => void }) {
  return (
    <span className="fb-rmchip">
      <Chip {...chip} />
      <button type="button" className="x-rm" aria-label={`Remove ${chip.name}`} onClick={onRemove}>
        <Icon name="close" size={14} />
      </button>
    </span>
  );
}

/** The one "Add" style: a plain text button, verb + noun, an ellipsis when it opens a picker. */
export function AddButton({ children, onClick, label }: { children: ReactNode; onClick: () => void; label?: string }) {
  return (
    <button type="button" className="fb-btn is-quiet is-small fb-addt" onClick={onClick} aria-label={label}>
      <Icon name="add" size={14} />
      {children}
    </button>
  );
}

export function ChipRow({ children }: { children: ReactNode }) {
  return <div className="fb-chiprow">{children}</div>;
}

/** One property as a row: a label on the left, its value on the right (Linear, Figma). */
export function Row({ label, children, id }: { label: string; children: ReactNode; id?: string }) {
  return (
    <div className="fb-prow">
      <span className="x-l" id={id}>
        {label}
      </span>
      <div className="x-v">{children}</div>
    </div>
  );
}

/** A value shown as text while locked (multi-line text keeps its lines). */
export function Text({ children, mono, muted }: { children: ReactNode; mono?: boolean; muted?: boolean }) {
  return <p className={`fb-ptext${mono ? ' is-mono' : ''}${muted ? ' is-muted' : ''}`}>{children}</p>;
}

/** Without trailing undefined fields (keeps the saved JSON clean). */
export function prune<T extends object>(o: T): T {
  for (const k of Object.keys(o) as Array<keyof T>) if (o[k] === undefined || (Array.isArray(o[k]) && (o[k] as unknown[]).length === 0)) delete o[k];
  return o;
}
