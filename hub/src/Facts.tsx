import { useEffect, useRef, useState } from "react";
import type { Fact } from "../shared";
import type { Hub } from "./model";
import { Editor } from "./Review";

const filters = {
  all: "All", detail: "Details", pattern: "Habits", preference: "Preferences",
  decision: "Decisions", event: "Events", replaced: "Replaced",
};

export function Facts({ hub }: { hub: Hub }) {
  const { facts, episodes, pages } = hub.data;
  const [forget, setForget] = useState<Fact>();
  const target = facts.find(f => "memory:" + f.id === hub.focus);
  const episode = episodes.find(e => "memory:" + e.id === hub.focus);
  const [filter, setFilter] = useState<keyof typeof filters>(target?.validUntil ? "replaced" : "all");
  const [scope, setScope] = useState(episode?.scope ?? "session");
  const selected = useRef<HTMLDivElement>(null);
  const recent = useRef<HTMLHeadingElement>(null);
  const profile = facts.filter(f => f.profile && !f.validUntil);
  const current = facts.filter(f => !f.validUntil);
  function rows(key: keyof typeof filters) {
    if (key === "replaced") return facts.filter(f => f.validUntil);
    return key === "all" ? current : current.filter(f => f.kind === key);
  }
  useEffect(() => { selected.current?.scrollIntoView({ block: "center" }); }, [hub.focus]);

  return <div className="facts scroll">
    <div className="tidy">
      Alrai keeps this memory itself. <b>Last tidy-up · {hub.date(hub.data.at)}</b>
      <button className="btn" onClick={() => recent.current?.scrollIntoView()}>Recent summaries</button>
    </div>
    <div className="profile">
      <h2 className="caption">About you, in short</h2>
      {profile.length ? profile.map(f => /[.!?…。！？]$/.test(f.text.trim()) ? f.text.trim() : f.text.trim() + ".").join(" ")
        : "Alrai builds your profile as it learns your habits and preferences."}
    </div>
    <div className="links filters">
      {(Object.keys(filters) as (keyof typeof filters)[]).map(key =>
        <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>{filters[key]} {rows(key).length}</button>)}
    </div>
    <section>
      <div className="factRow caption"><span>What Alrai noticed</span><span>About</span><span>How sure · seen</span></div>
      {rows(filter).map(f => {
        const previous = facts.find(old => old.replacedBy === f.id);
        const next = facts.find(next => next.id === f.replacedBy);
        const exists = pages.some(p => p.address === f.about);
        const confidence = Math.round(f.confidence * 100);
        return <div className="factRow" key={f.id} ref={f === target ? selected : undefined} data-selected={f === target}>
          <div>
            {f.text}
            <small>
              <button onClick={() => hub.open(f.source)} disabled={hub.busy}>Chat · {hub.date(f.validFrom)}</button>
              {f.validUntil ? <> · Replaced {hub.date(f.validUntil)}
                {next && <> · <button onClick={() => hub.open("memory:" + next.id)}>Replaced by “{next.text}”</button></>}</>
                : previous && <button onClick={() => hub.open("memory:" + previous.id)}> · Was “{previous.text}”</button>}
            </small>
          </div>
          <div className="links"><button disabled={!exists} onClick={() => hub.open(f.about)}>
            {hub.path(f.about).slice(-2).join(" → ")}</button></div>
          <small title={f.lastUsed ? "Last used " + hub.date(f.lastUsed) : "Seen on " + hub.date(f.lastSeen)}>
            <span className="confidence"><i style={{ width: confidence + "%" }} /></span>
            {confidence}% · {f.days} {f.days === 1 ? "day" : "days"}
          </small>
          <button className="forget" disabled={hub.busy} onClick={() => setForget(f)}>Forget</button>
        </div>;
      })}
      {!rows(filter).length && <p className="hint">{filter === "all" ? "Details you share in chat appear here." : "Nothing in this group yet."}</p>}
    </section>
    <h2 ref={recent}>Recent summaries</h2>
    <div className="links filters">
      <button aria-pressed={scope === "session"} onClick={() => setScope("session")}>By chat</button>
      <button aria-pressed={scope === "day"} onClick={() => setScope("day")}>By day</button>
    </div>
    {!episodes.length && <p className="hint">Chat summaries will appear here.</p>}
    {episodes.filter(e => e.scope === scope).map(e => <div key={e.id} className="profile"
      data-selected={e === episode} ref={e === episode ? selected : undefined}>
      <h3 className="caption">{hub.date(e.at)}</h3>
      <p>{e.summary.replace(/^\d{4}-\d\d-\d\d /gm, "")}</p>
      <div className="links">{e.sources.map(link =>
        <button key={link} disabled={hub.busy} onClick={() => hub.open(link)}>Chat · {hub.title(link)}</button>)}</div>
    </div>)}
    {forget && <Editor title="Forget this fact?" danger submit="Forget" close={() => setForget(undefined)}
      save={async () => { const message = await window.alrai.forget(forget.id); await hub.refresh(); hub.setNotice(message); }}>
      <p>{forget.text}</p>
      <p className="hint">This removes the fact, its suggestions, linked summaries and any unchanged Map line from its card. Your chats and edited Map lines stay. Alrai can still use those edited lines.</p>
    </Editor>}
  </div>;
}
