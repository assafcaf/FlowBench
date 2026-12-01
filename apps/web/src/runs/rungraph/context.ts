/** What every part of the run's plan reads: the run's version, the clock, and how a file opens. */
import { createContext, useContext } from 'react';
import type { WorkflowFile } from '@flowbench/schema';

export interface RunGraphValue {
  /** The run's own saved version. */
  doc: WorkflowFile;
  now: number;
  /** Opens a run file in the file viewer. */
  onFile: (path: string) => void;
}

export const RunGraphContext = createContext<RunGraphValue | null>(null);

export function useRunGraph(): RunGraphValue {
  const v = useContext(RunGraphContext);
  if (!v) throw new Error('useRunGraph is used outside RunGraph.');
  return v;
}
