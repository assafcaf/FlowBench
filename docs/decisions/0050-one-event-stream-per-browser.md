# ADR-0050: The browser holds one event stream, shared by its tabs and split by topic

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after runs (c): three tabs hung every request.

## Context

Each open resource (a launch, a run) opened its own server-sent-event stream, in each tab. Browsers allow six HTTP/1.1 connections per host (the app is served over plain http on loopback, so HTTP/2 is not available), so three tabs used them all and every other request waited. The interim fix closes streams of hidden tabs; six visible tabs still fill the limit. The flaw is "one stream per resource per tab".

## Decision

- **The Gateway serves one stream per client, split by topic.** A client opens one stream and changes what it listens to with a separate request (subscribe, unsubscribe). Every event names its topic and carries that topic's sequence number, so a client that reconnects resumes each topic where it stopped.
- **The browser opens it once.** A SharedWorker owns the connection; tabs subscribe through it. Where SharedWorker is missing, the tabs elect one leader over BroadcastChannel that holds the stream and relays.
- One module in the web app opens it; a lint rule refuses `new EventSource` anywhere else.

## Consequences

- One connection per browser, whatever the number of tabs or open runs.
- A test opens 20 tabs on different runs and a Retry still answers within its budget.

## Alternatives considered

- **HTTP/2**: lifts the limit, but browsers speak it only over TLS, which a local install does not have.
- **Polling**: no limit, but late updates and load that grows with tabs.

## Amendment 1 (2026-12-08): the Registry's changes are a topic

FLOW-120 and FLOW-121: a tab opened before a save elsewhere kept showing the old version, and a project made in another tab was unknown to it, until a reload. The stream carried only runs, conversations and the launch, so open tabs never heard of a Registry change.

- **A `registry` topic** carries the Registry's own events (`RegistryEvent`, numbered by its seq, no gaps), from `after`, as any stored source does. A client that reconnects subscribes again from its last seq and misses nothing.
- **Pushed by the write, never polled.** The Gateway reads `events.read` as the person, and every command the Registry accepts through the Gateway's Registry port wakes the topic's readers (assumption GA20). Every project is shared by everyone who signs in, so nothing is filtered; per-person projects would filter there.
- **Where a tab starts.** `events.read` names the Registry's `head`; the tab reads it before it reads anything else, so a change after it comes on the topic and one before it is in what the tab read.
- **The web app** follows the topic once per tab, over the browser's one stream. It reads the project list again when an event names a project it lacks or a newer revision, and the open project when its revision moved past the one the tab holds, after the writes the tab already sent (its own saves are not news). With no unsaved edit the tab shows the change (an open draft takes it as one undo step); with one, it keeps the edit and offers **Reload**: the stale revision makes the Registry refuse the edit's save anyway (G12).
- Rejected: polling the list and the open project (late, and load that grows with tabs, as above); a `live` frame per write with no seq (a tab that reconnects would miss what changed meanwhile).

