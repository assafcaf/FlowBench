/**
 * How a canvas is shown. The editor's canvas is the default (no provider); the run page draws the
 * same blocks and wires read only, over the run's own workflow file, each block wearing its run
 * state (docs/runs-workspace.md). One canvas, two uses: what a block looks like is said once.
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { createContext, useContext } from 'react';
import type { IconName } from '../ui/icons';

/** A block's run state, worded by the run page (canvas code knows no run words). */
export interface RunMark {
  state: string;
  word: string;
  icon: IconName;
  tone: string;
  /** A short second fact: "2 of 3 done", "57%". */
  badge?: string;
}

export interface CanvasMode {
  readOnly: boolean;
  /** The file the blocks come from, when it is not the editor's (a run's pinned version). */
  doc?: WorkflowFile;
  /** Each block's run state, by step id. */
  run?: ReadonlyMap<Slug, RunMark>;
  /** Opens a nested workflow's block (read only: in place of the editor's peek). */
  open?: (step: Slug) => void;
}

const EDITOR: CanvasMode = { readOnly: false };
export const CanvasModeContext = createContext<CanvasMode>(EDITOR);
export const useCanvasMode = (): CanvasMode => useContext(CanvasModeContext);
