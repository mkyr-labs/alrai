import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { plain } from "./Markdown";
import { memoryText } from "./memoryText";
import type { Result } from "../shared";
import { errorText, type Hub } from "./model";
import { pages, pageIds, sections, sectionIds, type Destination } from "./navigation";

type Props = {
  close: () => void;
  navigate: (id: Destination) => void;
  hub: Hub;
};

export function Palette({ close, navigate, hub }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [results, setResults] = useState<Result[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const term = query.trim();
  const matchedFacts = hub.data.facts.filter(f => results.some(r => r.address === "memory:" + f.id));
  function sourceFor(address: string) {
    return matchedFacts.find(f => f.source === address && f.text.startsWith(hub.title(address).replace(/…$/, "")));
  }
  function heading(address: string) {
    if (!address.startsWith("chat:")) return hub.title(address);
    const source = sourceFor(address);
    return source ? "Chat · " + hub.title(source.about) : plain(hub.title(address));
  }
  function preview({ address, text, plugin }: Result) {
    if (plugin) return text;
    const fact = hub.data.facts.find(f => "memory:" + f.id === address);
    if (fact) return fact.validUntil ? "Replaced " + hub.date(fact.validUntil) : "Remembered " + hub.date(fact.created);
    const chat = hub.data.chats.find(c => c.address === address);
    if (chat) return hub.date(chat.at) + " · " + (sourceFor(address) ? "Open original chat" : plain(chat.preview));
    return address.startsWith("memory:") ? memoryText(text.replace(/^\d{4}-\d\d-\d\d /gm, "")) : plain(text);
  }
  const shortcuts = [
    { id: "chat", title: "Chat", icon: "chat" as const, group: "Go to" },
    ...pageIds.map(id => ({ id, title: pages[id].title, icon: id, group: "Go to" })),
    ...hub.data.plugins.filter(p => p.screen).map(p => ({
      id: "plugin/" + p.id, title: p.name, icon: "manage" as const, group: "Go to",
    })),
    ...sectionIds.map(id => ({ id, ...sections[id], group: "Settings" })),
  ];
  const matches = [
    ...results.map(({ address, title, item, plugin }) => ({
      id: address, title: item || plugin ? title : heading(address),
      group: item ? hub.data.calendar!.name : hub.data.plugins.find(p => p.id === plugin)?.name ?? "In your files",
      icon: item || plugin ? "manage" as const : address.startsWith("chat:") ? "chat" as const : address.startsWith("map:") ? "note" as const : "memory" as const,
    })),
    ...shortcuts.filter(({ title, group }) =>
      (group + " " + title).toLowerCase().includes(term.toLowerCase())).slice(0, 6),
  ];
  const selected = matches[index];

  useEffect(() => {
    if (!term) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const found = await window.alrai.search(term);
        if (active) {
          // Day and session summaries can repeat the same turn word for word.
          const seen = new Set(found.filter(item => item.address.startsWith("chat:") || item.address.startsWith("memory:f"))
            .map(item => (item.address.startsWith("chat:") ? item.title : item.text).trim().toLowerCase()));
          setResults(found.filter(item => {
            if (!/^memory:(day|session)-/.test(item.address)) return true;
            const key = item.text.replace(/^\d{4}-\d\d-\d\d /gm, "").trim().toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }));
        }
      } catch (e) { if (active) setError(errorText(e)); }
      finally { if (active) setLoading(false); }
    }, 100);
    return () => { active = false; clearTimeout(timer); };
  }, [term]);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  function open(id?: string) {
    close();
    const result = results.find(r => r.address === id);
    if (result?.item) hub.openPlan(result.item);
    else if (result?.plugin && result.target) hub.openPlugin(result.plugin, result.target);
    else if (!id) hub.ask(term);
    else if (id === "chat") hub.showChat();
    else if (id.includes(":")) hub.open(id);
    else navigate(id as Destination);
  }

  return (
    <dialog ref={dialog} className="card palette" aria-label="Search and ask"
      onCancel={close} onClick={event => {
        if (event.target === dialog.current) close();
      }}>
      <div className="query">
        <Icon name="search" />
        <input aria-label="Search everything or ask Alrai" placeholder="Search everything or ask Alrai"
          role="combobox" aria-controls="shortcuts" aria-expanded="true" aria-activedescendant={selected?.id ?? "ask"}
          value={query} onChange={event => {
            const value = event.target.value;
            if (value.trim() !== term) { setResults([]); setLoading(!!value.trim()); setError(""); }
            setQuery(value); setIndex(0);
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              if (!loading && !event.repeat) open(selected?.id);
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const count = matches.length + 1;
              setIndex((index + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
            }
          }} />
        <button className="key" onClick={close} aria-label="Close search">Esc</button>
      </div>
      <div className="options" id="shortcuts" role="listbox" aria-label="Shortcuts">
        {loading && <p role="status">Searching…</p>}
        {error && <p role="alert">{error}</p>}
        {!error && term && !loading && !results.length && <p role="status">No matches in your plugins, chats, pages or memories.</p>}
        {matches.map(({ id, title, icon, group }, i) => (
          <div key={id} role="presentation">
            {group !== matches[i - 1]?.group && <h3>{group}</h3>}
            <button role="option" aria-selected={index === i} id={id} onClick={() => open(id)}>
              <span><Icon name={icon} path={results[i]?.item ? hub.data.calendar?.icon :
                hub.data.plugins.find(p => p.id === results[i]?.plugin || id === "plugin/" + p.id)?.icon} /></span><div>{results[i]?.item?.done ? <s>{title}</s> : title}
                {results[i] && <small>{results[i].item?.done && "Done · "}{preview(results[i])}</small>}</div>
            </button>
          </div>
        ))}
        <h3>Assistant</h3>
        <button role="option" disabled={loading} aria-selected={!selected} id="ask" onClick={() => open()}>
          <span><Icon name="star" /></span>
          <div>{term ? "Ask Alrai “" + term + "”" : "Ask Alrai"}</div>
        </button>
      </div>
      <footer><span>↑ ↓ move</span><span>Enter open</span><span>Esc close</span></footer>
    </dialog>
  );
}
