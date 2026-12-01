/** Arrow keys move a selected block one step per press (useCanvasKeys); the canvas folds a run
 *  of presses into one undo step. Returns when an arrow key was last pressed. */
import { useEffect, useRef } from 'react';

export function useArrowNudge() {
  const lastArrow = useRef(0);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key.startsWith('Arrow')) lastArrow.current = Date.now();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return lastArrow;
}
