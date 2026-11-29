/**
 * PLACEHOLDER owned by T09: Dress / export (docs/03 §3.5). Keep the export name `DressExport`;
 * props are `MountProps` (apps/web/src/shell/mounts.ts).
 */
import type { MountProps } from '../shell/mounts';

export function DressExport({ doc, hasErrors }: MountProps) {
  return (
    <div className="fb-page fb-mount" data-mount="export">
      <div className="fb-card">
        <h3>Download or dress a repo</h3>
        <p className="fb-note">
          The zip of {doc.harness.name} {doc.harness.version} and the dress stepper land here.
          {hasErrors ? ' Fix the errors first: nothing compiles while there are errors.' : ''}
        </p>
      </div>
    </div>
  );
}
