/**
 * The block's panel on the run graph: what a block is, as the editor's inspector shows it, read only
 * (the run's pinned version, never the draft). It slides in over the graph's right side on a click,
 * like the editor's; Escape or × closes it. The run state of the block stays in the columns below.
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { useEffect, useRef } from 'react';
import { FindingsCtx, LockedCtx } from '../inspector/common';
import { StepDetails } from '../inspector/StepDetails';
import '../inspector/inspector.css';
import { nameOf } from '../store/names';
import { wfOf } from '../store/ops';
import { Button } from '../ui/controls';
import { Icon, TypeIcon } from '../ui/Icon';
import { STEP } from '../ui/types';

export function RunInspector({ doc, wf, id, onClose }: { doc: WorkflowFile; wf: Slug; id: Slug; onClose: () => void }) {
  const step = wfOf(doc, wf)?.steps.find((s) => s.id === id);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !ref.current) return;
      if (document.activeElement && document.activeElement !== document.body && !ref.current.contains(document.activeElement) && !document.activeElement.closest('.fb-runcanvas')) return;
      onClose();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  if (!step) return null;
  const name = nameOf(doc, wf, step.id);
  return (
    <div className="fb-idock fb-rinsp">
      <aside ref={ref} className="fb-inspector fb-insp" aria-label={`${name}: the block, read only`}>
        <header>
          <div className="x-kind">
            <TypeIcon kind={{ step: step.kind }} size={14} />
            {step.kind === 'workflow' ? 'Sub-workflow' : STEP[step.kind].word}
          </div>
          <h2 tabIndex={-1}>{name}</h2>
          <div className="x-acts">
            <Button kind="quiet" size="md" icon className="x-close" aria-label="Close the block's panel" aria-keyshortcuts="Escape" onClick={onClose}>
              <Icon name="close" size={16} />
            </Button>
          </div>
        </header>
        <div className="x-body">
          <LockedCtx.Provider value>
            <FindingsCtx.Provider value={false}>
              <StepDetails key={step.id} doc={doc} wf={wf} step={step} />
            </FindingsCtx.Provider>
          </LockedCtx.Provider>
        </div>
      </aside>
    </div>
  );
}
