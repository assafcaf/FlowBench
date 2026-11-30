/**
 * Talk: a side conversation beside a run (docked on the right of the run page). Each talk is its
 * own agent session that is told where the run is on every turn; it reads freely, asks before it
 * runs a command or changes a file, and proposes changes to the run (Retry with a note, a message
 * to the run, Resume) that you apply with one press. Opening a talk from a card ("Talk about
 * this") continues the talk about that card, so related questions share one context.
 * `talkHint`, `proposalState` and `talkFor` are the pure parts (tested).
 */
import { useEffect, useRef, useState } from "react";
import { Button, EmptyState } from "../ui";
import { Icon } from "../ui/Icon";
import { Markdown } from "../ui/Markdown";
import { editor } from "../store/editor";
import {
  answerTalkPermission,
  applyTalkAction,
  openTalk,
  RunsError,
  sayInTalk,
  stopTalk,
  type NeedsItem,
  type RunView,
  type Talk,
  type TalkAction,
  type TalkLine,
} from "./api";
import { loadTalk, loadView, useRuns } from "./store";
import { clock, duration, isFinished } from "./words";

const NO_TALKS: Talk[] = [];
const toast = (t: string) => editor().getState().toast(t);
const fail = (e: unknown, what: string) =>
  toast(e instanceof RunsError ? e.message : what);

/** Which talk the panel opens: the one about `about`, else the one asked for, else none (a new one). */
export function talkFor(
  talks: Talk[],
  o: { tid?: string; about?: string },
): Talk | undefined {
  if (o.tid) return talks.find((t) => t.id === o.tid);
  if (o.about) return talks.find((t) => t.about === o.about);
  return undefined;
}

/** Can a proposal be applied now, and if not, why (pure). */
export function proposalState(
  a: TalkAction,
  talk: Talk | undefined,
  run: Pick<RunView, "state" | "items">,
): { can: boolean; why?: string; done?: true } {
  if (talk?.applied?.[a.id]) return { can: false, done: true };
  if (isFinished(run.state))
    return { can: false, why: "The run has finished." };
  if (
    a.do === "retry" &&
    !run.items.some((i) => i.kind === "halt" && !i.answered && !i.expired)
  )
    return { can: false, why: "No step is halted now." };
  if (a.do === "resume" && run.state !== "stopped")
    return { can: false, why: "The run is not stopped." };
  return { can: true };
}

/** The line under the composer. */
export const talkHint = (about?: NeedsItem): string =>
  about
    ? `It knows this ${about.kind === "halt" ? "halt" : about.kind}, where the run is, and reads its log and files. It asks before it runs anything.`
    : "It knows where the run is and reads its log and files. It asks before it runs anything. The run is not interrupted.";

function Proposal({
  a,
  rid,
  talk,
  run,
}: {
  a: TalkAction;
  rid: string;
  talk: Talk;
  run: RunView;
}) {
  const [busy, setBusy] = useState(false);
  const st = proposalState(a, talk, run);
  const go = async () => {
    setBusy(true);
    try {
      await applyTalkAction(rid, talk.id, a.id);
      void loadView(rid);
    } catch (e) {
      fail(e, "It was not applied.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`fb-tprop${st.done ? " is-done" : ""}`}>
      <span className="x-k">
        {a.do === "retry"
          ? "Retry the halted step"
          : a.do === "message"
            ? "Tell the run"
            : "Resume the run"}
      </span>
      {a.text ? <p className="x-t">{a.text}</p> : null}
      {st.done ? (
        <span className="x-done">
          <Icon name="check" size={14} /> Applied
        </span>
      ) : (
        <span className="x-row">
          <Button
            kind="primary"
            size="md"
            disabled={!st.can || busy}
            onClick={() => void go()}
          >
            {a.label}
          </Button>
          {st.why ? <span className="x-why">{st.why}</span> : null}
        </span>
      )}
    </div>
  );
}

function Lines({
  lines,
  rid,
  talk,
  run,
}: {
  lines: TalkLine[];
  rid: string;
  talk: Talk;
  run: RunView;
}) {
  return (
    <ol className="fb-tlines">
      {lines.map((l, i) => (
        <li key={i} className={`x-line is-${l.kind}`}>
          {l.kind === "you" ? (
            <div className="x-you">{l.text}</div>
          ) : l.kind === "text" ? (
            <div className="x-said">
              {l.text ? <Markdown text={l.text} /> : null}
              {l.actions?.map((a) => (
                <Proposal key={a.id} a={a} rid={rid} talk={talk} run={run} />
              ))}
            </div>
          ) : l.kind === "tool" ? (
            <span className="x-tool">
              <Icon name={l.ok === false ? "error" : "check"} size={14} />{" "}
              {l.text}
            </span>
          ) : (
            <span className="x-notice">{l.text}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

function Permission({ rid, talk }: { rid: string; talk: Talk }) {
  const p = talk.permission!;
  const [busy, setBusy] = useState(false);
  const go = async (opt: string) => {
    setBusy(true);
    try {
      await answerTalkPermission(rid, talk.id, opt);
    } catch (e) {
      fail(e, "The answer was not sent.");
    } finally {
      setBusy(false);
    }
  };
  const first = p.options.findIndex((o) => o.kind?.startsWith("allow"));
  return (
    <div className="fb-tperm" role="group" aria-label="It asks to">
      <span className="x-k">It asks to</span>
      <span className="x-tt">{p.title}</span>
      {p.detail ? <pre className="x-detail">{p.detail}</pre> : null}
      <span className="x-row">
        {p.options.map((o, i) => (
          <Button
            key={o.optionId}
            size="md"
            kind={i === first ? "primary" : undefined}
            disabled={busy}
            onClick={() => void go(o.optionId)}
          >
            {o.name}
          </Button>
        ))}
      </span>
    </div>
  );
}

export function TalkPanel({
  run,
  open,
  onClose,
}: {
  run: RunView;
  open: { tid?: string; about?: string; n: number };
  onClose: () => void;
}) {
  const rid = run.rid;
  const talks = useRuns((s) =>
    s.view?.rid === rid ? (s.view.talks ?? NO_TALKS) : NO_TALKS,
  );
  const [sel, setSel] = useState<{ tid?: string; about?: string }>({
    ...(open.tid ? { tid: open.tid } : {}),
    ...(open.about ? { about: open.about } : {}),
  });
  useEffect(() => {
    setSel({
      ...(open.tid ? { tid: open.tid } : {}),
      ...(open.about ? { about: open.about } : {}),
    });
  }, [open.n, open.tid, open.about]);
  const talk = talkFor(talks, sel);
  const lines = useRuns((s) =>
    talk && s.view?.rid === rid ? s.view.talkLines?.[talk.id] : undefined,
  );
  const about = run.items.find((i) => i.id === (talk?.about ?? sel.about));
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (talk && !lines) void loadTalk(rid, talk.id).catch(() => undefined);
  }, [rid, talk?.id, !!lines]);
  useEffect(() => {
    box.current?.focus();
  }, [open.n]);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [lines?.length, talk?.permission?.id, talk?.working]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) =>
      e.key === "Escape" &&
      !(e.target as HTMLElement)?.closest?.(".fb-rdlg") &&
      onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    try {
      if (talk) await sayInTalk(rid, talk.id, t);
      else {
        const tid = await openTalk(rid, t, sel.about);
        setSel({ tid });
        await loadTalk(rid, tid);
      }
      setText("");
    } catch (e) {
      fail(e, "The message was not sent.");
    } finally {
      setSending(false);
    }
  };

  const others = talks.filter((t) => t.id !== talk?.id);
  return (
    <aside className="fb-talk" aria-label="Talk about this run">
      <header className="x-head">
        <div className="x-titles">
          <h2 className="x-h">
            {talk?.title ??
              (about
                ? `${about.step ?? about.key ?? "The run"} ${about.kind === "halt" ? "halted" : about.kind}`
                : "New talk")}
          </h2>
          <span className="x-sub">
            {talk
              ? `Started ${clock(talk.startedAt)}`
              : "A side conversation about this run"}
          </span>
        </div>
        {talk || others.length ? (
          <Button
            kind="quiet"
            size="md"
            title="Start a new talk with its own context"
            onClick={() => (setSel({}), setText(""), box.current?.focus())}
          >
            <Icon name="add" size={14} /> New
          </Button>
        ) : null}
        <Button kind="quiet" icon aria-label="Close" onClick={onClose}>
          <Icon name="close" size={16} />
        </Button>
      </header>
      {others.length ? (
        <nav className="x-others" aria-label="Other talks">
          {others.map((t) => (
            <button
              key={t.id}
              type="button"
              className="x-other"
              onClick={() => setSel({ tid: t.id })}
            >
              <span className="x-n">{t.title}</span>
              <span className="x-a">
                {t.working
                  ? "answering…"
                  : `${duration(Date.now() - Date.parse(t.lastAt ?? t.startedAt))} ago`}
              </span>
            </button>
          ))}
        </nav>
      ) : null}
      <div className="x-body">
        {talk && lines ? (
          <>
            <Lines lines={lines} rid={rid} talk={talk} run={run} />
            {talk.permission ? <Permission rid={rid} talk={talk} /> : null}
            {talk.working && !talk.permission ? (
              <p className="x-working">Thinking…</p>
            ) : null}
          </>
        ) : talk ? (
          <p className="x-working">Reading the talk…</p>
        ) : (
          <EmptyState inline icon="chats">
            {about
              ? "Ask how to get past it, or tell it what to fix."
              : "Ask what the run is doing, why something failed, or tell it what to fix."}
          </EmptyState>
        )}
        <div ref={end} />
      </div>
      <form
        className="x-compose"
        onSubmit={(e) => (e.preventDefault(), void send())}
      >
        <textarea
          ref={box}
          className="fb-input fb-area"
          rows={3}
          aria-label="Message"
          value={text}
          placeholder={
            about?.kind === "halt"
              ? "e.g. Why did it halt? Can you fix it?"
              : "e.g. What is it doing now?"
          }
          disabled={sending}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="x-acts">
          <span className="x-hint">{talkHint(about)}</span>
          {talk?.working ? (
            <Button
              size="md"
              onClick={() =>
                void stopTalk(rid, talk.id).catch((e) =>
                  fail(e, "It did not stop."),
                )
              }
            >
              <Icon name="stop" size={14} /> Stop
            </Button>
          ) : null}
          <Button
            type="submit"
            size="md"
            disabled={sending || !text.trim() || !!talk?.working}
            title="⌘↵"
          >
            Send
          </Button>
        </div>
      </form>
    </aside>
  );
}
