import { useEffect, useRef, useState, type RefObject } from "react";
import type { useDemoChat } from "./demo";
import { Icon } from "./Icon";

type Conversation = ReturnType<typeof useDemoChat>;

function Approval({ change, decide }: {
  change: NonNullable<Conversation["pending"]>;
  decide: Conversation["decide"];
}) {
  const [editing, setEditing] = useState(false);
  const [time, setTime] = useState(change.times[0]);
  return (
    <section className="card approval" aria-label="Needs your OK" tabIndex={-1}>
      <h3>Needs your OK</h3>
      <p>Move <b>{change.title}</b><br />
        <s>{change.before}</s> → {change.date} · {editing
          ? <select autoFocus aria-label="Other time" value={time} onChange={event => setTime(event.target.value)}>
            {change.times.map(option => <option key={option}>{option}</option>)}
          </select>
          : time}
      </p>
      <div>
        <button className="btn primary" onClick={() => decide(time)}>Move it</button>
        {!editing && <button className="btn" onClick={() => setEditing(true)}>Other time</button>}
        <button className="btn" onClick={() => decide()}>Cancel</button>
      </div>
    </section>
  );
}

type ChatProps = {
  chat: Conversation;
  display: "closed" | "panel" | "full";
  context: string;
  toggleSize: () => void;
  voice: () => void;
  input: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraft: (value: string) => void;
};

export function Chat({ chat, display, context, toggleSize, voice, input, draft, onDraft }: ChatProps) {
  const [showContext, setShowContext] = useState(true);
  const log = useRef<HTMLDivElement>(null);
  const expanded = display === "full";
  const sizeAction = expanded ? "Return to panel" : "Expand chat";

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat.messages, display]);

  function submit() {
    if (!draft.trim()) return;
    chat.send(draft.trim());
    onDraft("");
    input.current?.focus();
  }

  function newChat() {
    chat.start();
    onDraft("");
    input.current?.focus();
  }

  return (
    <aside className="card assistant" aria-label="Assistant" hidden={display === "closed"}>
      <header>
        <h2>{expanded ? "Chat" : "Assistant"}</h2>
        <button className="icon-button" aria-label="New chat" title="New chat" onClick={newChat}>
          <Icon name="add" />
        </button>
        <button className="icon-button" aria-label={sizeAction} title={sizeAction} onClick={toggleSize}>
          <Icon name={expanded ? "shrink" : "expand"} />
        </button>
      </header>
      <div className="messages" role="log" ref={log}>
        <div className="thread">
          {!chat.messages.length && <div className="empty"><strong>New chat</strong>Ask Alrai a question.</div>}
          {chat.messages.map((message, index) => (
            <div className={message.from === "me" ? "me" : "reply"} key={index}>
              {message.text}
              {message.used && <div className="used" aria-label="Used">
                {message.used.map(chip => <span key={chip}>{chip}</span>)}
              </div>}
            </div>
          ))}
          {chat.pending && <Approval change={chat.pending} decide={chat.decide} />}
        </div>
      </div>
      <div className="composer">
        {showContext && <button className="context" title="Remove context" onClick={() => setShowContext(false)}>
          <Icon name="eye" />Looking at: {context}<Icon name="close" />
        </button>}
        <div className="entry">
          <textarea ref={input} rows={1} placeholder="Reply or ask…" aria-label="Reply or ask"
            value={draft} onChange={event => onDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }} />
          <button className="icon-button" aria-label="Voice settings" title="Voice settings" onClick={voice}>
            <Icon name="voice" />
          </button>
          <button className="icon-button primary" aria-label="Send" title="Send" onClick={submit} disabled={!draft.trim()}>
            <Icon name="send" />
          </button>
        </div>
        <div className="chat-status"><i className="diamond" />{chat.provider.name} · {chat.provider.detail}</div>
      </div>
    </aside>
  );
}
