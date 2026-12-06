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
