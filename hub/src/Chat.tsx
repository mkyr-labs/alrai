import { Fragment, useEffect, useRef } from "react";
import { PlanReview } from "./PlanReview";
import { Icon } from "./Icon";
import { date, type Hub } from "./model";
import { Markdown, plain } from "./Markdown";

export function Recent({ hub, all = false }: { hub: Hub; all?: boolean }) {
  return <>{hub.data.chats.filter(c => !all || !hub.data.jobs.some(j => "chat:" + j.session === c.address))
    .slice(0, all ? undefined : 3).map(chat =>
    <button className="recent" key={chat.address} aria-current={chat.address === "chat:" + hub.session || undefined}
      disabled={hub.busy} onClick={() => hub.open(chat.address)}>
      <span>{plain(chat.title)}<small>{plain(chat.preview)}</small></span>
      <time title={date(chat.at)}>{new Date(chat.at).toLocaleString("en-US", {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
      })}</time>
    </button>)}</>;
}

export function Entry({ hub, quick = false }: { hub: Hub; quick?: boolean }) {
  const label = quick ? "Ask Alrai or tell it what to do…" : "Reply or ask…";
  return <div className="entry">
    <textarea ref={quick ? undefined : hub.input} rows={1} placeholder={label} aria-label={label}
      value={hub.draft} onChange={event => hub.write(event.target.value)}
      onKeyDown={event => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          void hub.send();
        }
      }} />
    <button className="icon-button primary" aria-label="Send" title={hub.checking ? "Checking provider…" : "Send"}
      onClick={hub.send} disabled={hub.busy || hub.checking || !hub.draft.trim()}>
      <Icon name="send" />
    </button>
  </div>;
}

export function Chat({ hub }: { hub: Hub }) {
  const { data, display, setDisplay, showChat } = hub;
  const jobs = data.jobs.filter(job => job.session === hub.session);
  const active = data.jobs[0];
  const log = useRef<HTMLDivElement>(null);
  const full = display === "full";
  const sizeAction = full ? "Return to panel" : "Expand chat";
  const newChat = () => showChat(crypto.randomUUID(), full);
  const pending = data.suggestions.filter(s => s.source === "chat:" + hub.session);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [data.turns.length, display, jobs.length, active?.reply, hub.session]);

  return (
    <aside className="card assistant" aria-label="Assistant" hidden={display === "closed"}>
      {full && <nav aria-label="Recent chats">
        <h2>Recent chats</h2>
        <button className="btn primary" disabled={hub.busy} onClick={newChat}>+ New chat</button>
        {data.jobs.filter((job, i) => data.jobs.findIndex(j => j.session === job.session) === i).map(job =>
          <button key={job.id} className="recent running" onClick={() => showChat(job.session)}>
            <span>{job.message}<small>{job !== active ? "Queued" : job.reply ? "Saving to memory…" : "Thinking…"}</small></span>
          </button>)}
        <Recent hub={hub} all />
      </nav>}
      <section className="conversation">
        <header>
          <h2>{full ? "Chat" : "Assistant"}</h2>
          {!full && <button className="icon-button" aria-label="New chat" title="New chat" disabled={hub.busy} onClick={newChat}>
            <Icon name="add" />
          </button>}
          <button className="icon-button" aria-label={sizeAction} title={sizeAction} onClick={() => setDisplay(full ? "panel" : "full")}>
            <Icon name={full ? "shrink" : "expand"} />
          </button>
        </header>
        <div className="messages" role="log" ref={log}>
          <div className="thread">
            {!data.turns.length && !jobs.length && <div className="empty"><strong>New chat</strong>
              Ask Alrai a question or tell it something to remember.
              {!hub.ready && <button className="subtle" onClick={() => hub.navigate("providers")}>Choose an AI provider</button>}
            </div>}
            {data.turns.map((turn, i) => (
              <Fragment key={turn.id ?? i}>
                <div className="me" title={date(turn.at)}>{turn.user}</div>
                <Markdown text={turn.answer} />
                {data.plan.pending.filter(item => item.turn === turn.id && item.session === hub.session)
                  .map(item => <PlanReview key={item.id} item={item} hub={hub} />)}
                {typeof turn.notice === "string" && <div className="mismatch">{turn.notice}</div>}
                <div className="links">{turn.links.filter(link => data.pages.some(p => p.address === link))
                  .map(link => <button key={link} onClick={() => hub.open(link)}>{hub.title(link)}</button>)}</div>
              </Fragment>
            ))}
            {jobs.map(job => <Fragment key={job.id}>
              <div className="me">{job.message}</div>
              {job.reply && <Markdown text={job.reply} />}
              <div className="progress" role="status">
                {job !== active ? "Queued" : job.reply ? "Saving to memory…" : "Thinking…"}
                <button className="btn" onClick={() => hub.stop(job.id)}>{job === active ? "Stop" : "Cancel"}</button>
              </div>
            </Fragment>)}
            {!!pending.length && <button className="btn review" onClick={() => hub.memory("suggestions")}>
              Review {pending.length} memory {pending.length === 1 ? "suggestion" : "suggestions"} →
            </button>}
          </div>
        </div>
        <div className="composer">
          <Entry hub={hub} />
          <button className="chat-status" onClick={() => hub.navigate("providers")}>
            <i className="diamond" />{hub.status}
          </button>
        </div>
      </section>
    </aside>
  );
}
