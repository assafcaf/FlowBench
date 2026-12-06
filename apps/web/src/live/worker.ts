/**
 * The SharedWorker that holds the browser's one live stream (ADR-0050). Every tab of the app on
 * this origin connects to the same worker; the worker runs one `Host` for them all.
 */
import { Host } from './host';
import { tabMsg, type HostMsg } from './protocol';

/** What this file needs of a SharedWorker's scope (the DOM lib types the page, not the worker). */
interface SharedScope {
  onconnect: ((e: MessageEvent) => void) | null;
  navigator: { locks?: LockManager };
}

const scope = self as unknown as SharedScope;
const host = new Host({ locks: scope.navigator.locks });

scope.onconnect = (e: MessageEvent) => {
  const port = e.ports[0];
  if (port === undefined) return;
  const post = (m: HostMsg): void => {
    port.postMessage(m);
  };
  port.onmessage = (ev: MessageEvent) => {
    const m = tabMsg(ev.data);
    if (m !== undefined) host.message(m, post);
  };
  port.start();
};
