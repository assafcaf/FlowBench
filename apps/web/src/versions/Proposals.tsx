/**
 * ADR-0067: the project's proposals beside its draft. The Versions page lists them above the
 * versions (name, who proposed it, where it started, when it was saved). One proposal's page
 * (`…/versions/proposal/<name>`) draws what it changes against the version it started from, as a
 * version's page does, and lets a person publish it as the next version or close it. An agent can
 * open and save proposals; only a person publishes or closes one.
 */
import type { ProposalSummary } from '@flowbench/contracts';
import type { WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useState } from 'react';
import { ago, when } from '../home/bits';
import { closeProposal, publishProposal, readProposal, useProposals } from '../store/projects';
import { href, proposalHref, versionHref } from '../store/route';
import { branchOf, useVersions, versionOf } from '../store/versions';
import { Icon } from '../ui/Icon';
import { PageHead } from '../ui/PageHead';
import { versionWord } from '../ui/stateWords';
import { diffDocs } from './diff';
import { DiffView } from './VersionsPage';
import './versions.css';

/** Who proposed it, in words: an agent working under a person's grant says so. */
export const proposer = (p: Pick<ProposalSummary, 'by' | 'via'>): string => (p.via === 'grant' ? `an agent for ${p.by}` : p.by);

/** Where it started: the version, and its branch when the project has more than one or it is not main. */
function Started({ p, branches }: { p: ProposalSummary; branches: number }) {
  return (
    <span className="x-line" data-label>
      <span className="x-from">from v{p.basedOn}</span>
      {branches > 1 || p.branch !== 'main' ? <span className="x-branch">{p.branch}</span> : null}
    </span>
  );
}

/** The Versions page's list of open proposals; nothing when there are none. */
export function ProposalList() {
  const list = useProposals();
  const vs = useVersions();
  const branches = useMemo(() => new Set(vs.map(branchOf)).size, [vs]);
  if (!list.length) return null;
  return (
    <section className="fb-props" aria-labelledby="h-props">
      <div className="x-sh">
        <h3 id="h-props">Proposals</h3>
        <span className="x-lead">Changes proposed beside the draft. Each is published on its own, by a person.</span>
      </div>
      <ol className="fb-vlist">
        {list.map((p) => (
          <li key={p.proposal} data-proposal={p.proposal}>
            <a className="x-main" href={proposalHref(p.proposal)}>
              <span className="x-top">
                <span className="x-vn">{p.proposal}</span>
                <span className="x-note">by {proposer(p)}</span>
                <span className="x-when" title={when(Date.parse(p.savedAt))}>
                  saved {ago(Date.parse(p.savedAt))}
                </span>
                <Started p={p} branches={branches} />
              </span>
            </a>
            <span className="x-acts">
              <a className="fb-btn is-small is-quiet" href={proposalHref(p.proposal)}>
                Review
              </a>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

type Read = { state: 'reading' } | { state: 'read'; summary: ProposalSummary; doc: WorkflowFile } | { state: 'gone'; why: string };

/** One proposal: what it changes against the version it started from, then Publish or Close. */
export function ProposalPage({ name }: { name: string }) {
  const listed = useProposals().find((p) => p.proposal === name);
  const list = useVersions();
  const [read, setRead] = useState<Read>({ state: 'reading' });
  // read again when the proposal is saved elsewhere (an agent at work): its revision moves
  const seen = listed?.revision;
  useEffect(() => {
    let live = true;
    readProposal(name).then(
      (r) => live && setRead({ state: 'read', ...r }),
      (e: unknown) => live && setRead({ state: 'gone', why: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [name, seen]);
  const base = read.state === 'read' ? versionOf(list, read.summary.basedOn) : undefined;
  const diff = useMemo(() => (read.state === 'read' && base ? diffDocs(base.doc, read.doc) : undefined), [read, base]);
  if (read.state === 'reading') return <div className="fb-page fb-vers" aria-busy="true" />;
  if (read.state === 'gone')
    return (
      <div className="fb-page fb-vers">
        <p role="status">
          {read.why} <a href={href({ screen: 'versions' })}>See the versions</a>
        </p>
      </div>
    );
  const p = read.summary;
  return (
    <div className="fb-page fb-vers fb-ver">
      <PageHead
        line={
          <>
            by {proposer(p)} · from <a href={versionHref(p.basedOn)}>v{p.basedOn}</a>
            {p.branch !== 'main' || new Set(list.map(branchOf)).size > 1 ? ` on ${p.branch}` : ''} · saved {ago(Date.parse(p.savedAt))}
          </>
        }
        actions={<Decide p={p} next={(list[0]?.n ?? p.basedOn) + 1} />}
      />
      {diff ? <DiffView diff={diff} doc={read.doc} /> : <p className="x-lead">v{p.basedOn}, the version it started from, is no longer kept, so there is nothing to compare it with.</p>}
    </div>
  );
}

/** Publish (with a note) or close: a person's call, said where they asked. */
function Decide({ p, next }: { p: ProposalSummary; next: number }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [said, setSaid] = useState<string>();
  const fail = (e: unknown) => {
    setBusy(false);
    setSaid(e instanceof Error ? e.message : String(e));
  };
  return (
    <form
      className="fb-pdecide"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setSaid(undefined);
        publishProposal(p.proposal, p.revision, note.trim() || `From proposal ${p.proposal}`).then((v) => {
          location.hash = versionHref(v.n);
        }, fail);
      }}
    >
      <input className="fb-input" aria-label="What it changes" placeholder="What it changes" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} disabled={busy} />
      <button type="submit" className="fb-btn is-small is-primary" disabled={busy} title={`Publish proposal ${p.proposal} as the next version on ${p.branch}, and close it`}>
        <Icon name="check" size={14} /> Publish as {versionWord(next)}
      </button>
      {closing ? (
        <>
          <button
            type="button"
            className="fb-btn is-small is-danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              closeProposal(p.proposal, p.revision).then(() => {
                location.hash = href({ screen: 'versions' });
              }, fail);
            }}
          >
            Close it
          </button>
          <button type="button" className="fb-btn is-small is-quiet" onClick={() => setClosing(false)} disabled={busy}>
            Keep it
          </button>
        </>
      ) : (
        <button type="button" className="fb-btn is-small is-quiet" title="Close this proposal without publishing it: its change is not kept" onClick={() => setClosing(true)} disabled={busy}>
          <Icon name="close" size={14} /> Close
        </button>
      )}
      {said !== undefined ? (
        <span className="x-why" role="alert">
          {said}
        </span>
      ) : null}
    </form>
  );
}
