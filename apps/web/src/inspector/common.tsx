/** Inspector helpers: the lock as a context, one undo step per edit, rows, removable chips, add buttons. */
import type { Slug, Step, WorkflowFile } from '@flowbench/schema';
import { createContext, useContext, type ReactNode } from 'react';
import { editor, type PickerRequest } from '../store/editor';
import { stepOf } from '../store/ops';
import { Chip, type ChipProps } from '../ui/Chip';
import { Button } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Icon } from '../ui/Icon';

/** True while the project is view only: the panel renders values as text and offers no writes. */
export const LockedCtx = createContext(false);
export const useLocked = (): boolean => useContext(LockedCtx);

/** False where the panel shows a doc other than the editor's (a run's pinned version): the editor's
 * findings are about its own draft, so they are left out. */
export const FindingsCtx = createContext(true);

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

/** The one remove control: a quiet × that shows on hover or focus, after the thing it removes. */
export function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button kind="quiet" size="md" icon className="x-rm" aria-label={label} onClick={onClick}>
      <Icon name="close" size={14} />
    </Button>
  );
}

/** Any reference (a Chip or a StepChip) with a remove control. */
export function Removable({ children, label, onRemove }: { children: ReactNode; label: string; onRemove: () => void }) {
  return (
    <span className="fb-rmchip">
      {children}
      <RemoveButton label={label} onClick={onRemove} />
    </span>
  );
}

/** A chip with a remove control. */
export function RemovableChip({ onRemove, ...chip }: ChipProps & { onRemove: () => void }) {
  return (
    <Removable label={`Remove ${chip.name}`} onRemove={onRemove}>
      <Chip {...chip} />
    </Removable>
  );
}

/** The one "Add" style: a quiet text button, verb + noun, an ellipsis when it opens a picker. */
export function AddButton({ children, onClick, label }: { children: ReactNode; onClick: () => void; label?: string }) {
  return (
    <Button kind="quiet" size="md" className="fb-addt" onClick={onClick} aria-label={label}>
      <Icon name="add" size={14} />
      {children}
    </Button>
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
