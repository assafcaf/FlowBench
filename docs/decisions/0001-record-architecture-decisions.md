# ADR-0001: Record architecture decisions

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the coordinator, on assaf's standing delegation of 2026-12-02 ("one session which has my approval to do whatever he see fit"); the independent review (PR #85) raised no objection

## Context

Decisions about FlowBench's architecture were made in chat threads and design docs. A new thread, or a new engineer, could not find why the code is shaped as it is, and could not tell a decision from a suggestion. The engineering standard asks that every decision a second reader would question is written down with its reason and approved by its owner.

## Decision

- Every architecture, design and stack decision is an ADR in `docs/decisions/`, in the format of this file (Nygard, 2011, plus "Decided by" and "Alternatives considered").
- An ADR starts as **Proposed**. Only assaf moves it to **Accepted** or **Rejected**. A later ADR can supersede it; the old one then says "Superseded by ADR-NNNN" and stays.
- Numbers are 0001, 0002, … with no gaps, and are never reused. `README.md` lists each ADR with its status.
- `npm run check:standard` checks all of this (rule A1).

## Consequences

- The reason for a decision is found next to the code, not in a chat that has scrolled away.
- Changing a decision takes a new ADR, which makes it slower and visible. That is the point.

## Alternatives considered

- **Decisions in Claude Docs or Confluence**: easy to read and comment on, but not versioned with the code, and a PR can't change both together.
- **No records, only code comments**: comments say what the code does, not why another design was not chosen.
