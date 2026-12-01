/**
 * A permission question's answer buttons: one per option, in the server's order, the first that
 * allows as the primary (ui/permission.ts). `primary: false` when another prompt on the view
 * already holds the one primary.
 */
import { Button } from './controls';
import { primaryOption } from './permission';

export { primaryOption };

export interface PermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

export function PermissionButtons({ options, onAnswer, primary = true, disabled, className }: { options: PermissionOption[]; onAnswer: (optionId: string) => void; primary?: boolean; disabled?: boolean; className?: string }) {
  const first = primary ? primaryOption(options) : -1;
  return (
    <>
      {options.map((o, i) => (
        <Button key={o.optionId} kind={i === first ? 'primary' : undefined} className={className} disabled={disabled} onClick={() => onAnswer(o.optionId)}>
          {o.name}
        </Button>
      ))}
    </>
  );
}
