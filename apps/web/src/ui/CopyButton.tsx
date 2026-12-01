/**
 * Copy to the clipboard: `copyText` for a menu item, `useCopied` for a control that shows a check
 * for a moment after, and `CopyButton`, a small ghost button that says "Copied" for that moment.
 */
import { useState } from 'react';
import { Button } from './controls';
import { Icon } from './Icon';

/** Writes `text` to the clipboard; `then` runs once it is there (nothing happens without a clipboard). */
export function copyText(text: string, then?: () => void): void {
  void navigator.clipboard?.writeText(text).then(() => then?.());
}

/** Whether something was just copied (true for `ms`), and the copy that sets it. */
export function useCopied(ms = 1500): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false);
  const copy = (text: string) =>
    copyText(text, () => {
      setCopied(true);
      setTimeout(() => setCopied(false), ms);
    });
  return { copied, copy };
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const { copied, copy } = useCopied();
  return (
    <Button small kind="ghost" onClick={() => copy(text)}>
      {copied ? (
        <>
          <Icon name="check" size={14} /> Copied
        </>
      ) : (
        label
      )}
    </Button>
  );
}
