/**
 * What each service must do by its row of the services doc ("The services": owns, commands and
 * queries, events). These are written as `todo` until the service's contract exists in
 * packages/contracts: a test against a body shape nobody has agreed would be a guess. Each todo
 * names the property it will prove, so the list is the plan; when a contract lands, the todos for
 * that service become tests here, and its binding goes in sut.ts.
 */
import { describe, it } from 'vitest';

describe('registry (projects, workflows, drafts, immutable versions by hash, Library, plugins)', () => {
  it.todo('publish freezes a version: getVersion(hash) returns the same bytes forever, whatever drafts change after');
  it.todo('the same definition published twice gives the same hash and one version, not two (idempotent by content)');
  it.todo('a hash is the hash of the definition: changing any field changes it, reordering object keys does not');
  it.todo('saveDraft with the same idempotencyKey twice saves once; DraftChanged is published once');
  it.todo('publish emits VersionPublished with the hash, in a gap-free stream');
  it.todo('a cleared browser loses nothing: every version, project and draft is read back from the Registry alone');
  it.todo('find answers workflows of the asking project only');
  it.todo('the Library (agents, skills, plugins) is versioned with the project, and a run pins what it used');
});

describe('repos (linked folders, dress state, repo settings)', () => {
  it.todo('addRepo of a folder that is not a git repository is refused with how to fix it');
  it.todo('preflight(repo, version) names every value the version needs and the repo lacks, and changes nothing');
  it.todo('dress is idempotent: dressing twice leaves the same files and one RepoDressed');
  it.todo('repo settings are read from the Repos store, never from a file the dev server wrote');
  it.todo('paths come from its own config, not from FLOWBENCH_READ_DIRS or the machine');
});

describe('inbox (open items and their decisions)', () => {
  it.todo('every AskedPerson in an engine stream opens exactly one item (ItemOpened), and only one, even if the event is delivered twice');
  it.todo('decide(item, answer) is idempotent by idempotencyKey: a double-click on Approve answers once');
  it.todo('an item answered in the CLI is gone from the web inbox at once (one truth)');
  it.todo('an item the engine expires (I11: join first, loop reset) leaves the inbox without a decision');
  it.todo('inbox(filter) never shows an item of another project');
});

describe('assistant (chat sessions and their transcripts)', () => {
  it.todo('a chat survives a restart of the Assistant and of the browser: transcripts live in its store');
  it.todo('edits the assistant makes reach the Registry as drafts, never as published versions');
  it.todo('stop ends the agent turn through ACP session/cancel and records it');
  it.todo('answerPermission goes back to the agent once; a second answer is refused as conflict');
  it.todo('no platform words are injected into the user’s agent prompt');
});

describe('insights (read models rebuilt from events)', () => {
  it.todo('dropping the read model and rebuilding it from the event streams gives the same answers');
  it.todo('usage(run) equals the sum of the tokens the agents reported in the run’s log, never an estimate');
  it.todo('reviewRun is read-only: it changes no run, no workflow and no repo');
  it.todo('history lists runs from the engine’s streams alone, in the order they started');
});

describe('gateway (routes every client call; SSE for live events)', () => {
  it.todo('every client (web, CLI, MCP) reaches the same services through it: an answer given in one shows in the others');
  it.todo('a client that missed events asks since seq and receives exactly the missing ones, in order');
  it.todo('a request without an actor is refused (who is asking)');
  it.todo('a service that is down answers unavailable with retryable true, and the gateway stays up');
  it.todo('every call is checked against its schema at the boundary: a malformed body is refused as invalid before any service sees it');
});
