/**
 * PLACEHOLDER owned by T09: the Compile preview (docs/03 §3.4). Keep the export name
 * `CompilePreview`; props are `MountProps` (apps/web/src/shell/mounts.ts).
 */
import type { MountProps } from '../shell/mounts';
import { ProblemList } from '../validate/ProblemList';

export function CompilePreview({ hasErrors, diagnostics }: MountProps) {
  return (
    <div className="fb-page fb-mount" data-mount="compile">
      <div className="fb-card">
        <h3>Compile preview</h3>
        <p className="fb-note">The file tree this workflow compiles to, with where every line came from, lands here.</p>
        {hasErrors ? <ProblemList items={diagnostics.filter((d) => d.level === 'error')} /> : <p className="fb-note">✓ The workflow has no errors.</p>}
      </div>
    </div>
  );
}
