import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { pages, pageIds, sections, sectionIds, type Destination } from "./navigation";

const shortcuts = [
  ...pageIds.map(id => ({ id, title: pages[id].title, icon: id, group: "Go to" })),
  ...sectionIds.map(id => ({ id, ...sections[id], group: "Settings" })),
];

type Props = {
  close: () => void;
  navigate: (id: Destination) => void;
  ask: (text: string) => void;
};

export function Palette({ close, navigate, ask }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const term = query.trim();
  const matches = shortcuts.filter(({ title, group }) =>
    (group + " " + title).toLowerCase().includes(term.toLowerCase())).slice(0, 6);
  const selected = matches[index];

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  function open(id?: Destination) {
    close();
    if (id) navigate(id);
    else ask(term);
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
          value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={event => {
            if (event.key === "Enter") open(selected?.id);
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const count = matches.length + 1;
              setIndex((index + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
            }
          }} />
        <button className="key" onClick={close} aria-label="Close search">Esc</button>
      </div>
      <div className="options" id="shortcuts" role="listbox" aria-label="Shortcuts">
        {matches.map(({ id, title, icon, group }, i) => (
          <div key={id} role="presentation">
            {group !== matches[i - 1]?.group && <h3>{group}</h3>}
            <button role="option" aria-selected={index === i} id={id} onClick={() => open(id)}>
              <span><Icon name={icon} /></span>{title}
            </button>
          </div>
        ))}
        <h3>Assistant</h3>
        <button role="option" aria-selected={!selected} id="ask" onClick={() => open()}>
          <span><Icon name="star" /></span>
          <div>{term ? "Ask Alrai “" + term + "”" : "Ask Alrai"}</div>
        </button>
      </div>
      <footer><span>↑ ↓ move</span><span>Enter open</span><span>Esc close</span></footer>
    </dialog>
  );
}
