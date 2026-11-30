/**
 * Message boxes send on Enter, like every chat app (Slack, Messages, ChatGPT): Shift+Enter is a new
 * line, and Enter while an input method is composing (Japanese, Chinese…) is left to it.
 */
export function sendsOnEnter(e: { key: string; shiftKey: boolean; altKey?: boolean; nativeEvent?: { isComposing?: boolean }; keyCode?: number }): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent?.isComposing && e.keyCode !== 229;
}
