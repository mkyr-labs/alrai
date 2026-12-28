import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { localDay } from "@alrai/kit/day";
import type { Summary } from "../index";

const paths = {
  search: "M16 16l5 5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
  tag: "M3 3h9l9 9-9 9-9-9z M8 8h.1",
  pin: "M14 3l7 7 M15 4l-6 5-4 .5L14.5 19l.5-4 5-6 M10 14l-7 7",
  archive: "M3 4h18v5H3z M5 9v11h14V9 M10 13h4",
  unarchive: "M3 4h18v5H3z M5 9v11h14V9 M9 15l3-3 3 3 M12 12v5",
  delete: "M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7",
  edit: "M4 16L17 3l4 4L8 20l-5 1z M14 6l4 4",
  note: "M4 3h16v13l-5 5H4z M15 21v-5h5 M8 8h8 M8 12h5",
  back: "M10 5l-7 7 7 7 M3 12h18",
  warning: "M12 3L2 21H22z M12 10v4 M12 17v.2",
  close: "M6 6l12 12 M18 6L6 18",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>;
}

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const fullDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

// Keep a small buffer on both sides of the viewport, including during keyboard navigation.
export function List({ items, selected, choose, today, actions }: {
  actions?(item: Summary): ReactNode;
  items: Summary[]; selected: number; choose: (index: number, open: boolean) => void; today: string;
}) {
  const rowHeight = actions ? 109 : 72;
  const box = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = box.current!;
    setHeight(element.clientHeight);
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = box.current!;
    const top = selected * rowHeight;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + rowHeight > element.scrollTop + element.clientHeight)
      element.scrollTop = top + rowHeight - element.clientHeight;
    setOffset(element.scrollTop);
  }, [selected, items[selected]?.id, rowHeight]);
  const start = Math.max(0, Math.floor(offset / rowHeight) - 6);
  const end = Math.ceil((offset + height) / rowHeight) + 6;
  return <div ref={box} className="notes-list" role={actions ? "list" : "listbox"} aria-label="Notes" tabIndex={0}
    aria-activedescendant={!actions && selected >= start && selected < end ? "note-row-" + selected : undefined}
    onScroll={event => setOffset(event.currentTarget.scrollTop)}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      const next = { ArrowDown: selected + 1, ArrowUp: selected - 1, Home: 0, End: items.length - 1,
        Enter: selected, " ": selected }[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      choose(Math.max(0, Math.min(next, items.length - 1)), event.key === "Enter" || event.key === " ");
    }}>
    <div style={{ height: items.length * rowHeight }}>
      {items.slice(start, end).map((item, i) => {
        const index = start + i;
        const day = item.created && localDay(item.created);
        const style = { top: index * rowHeight, height: rowHeight };
        const preview = <>
          <span>{item.problem ? <span className="notes-alert"><Icon name="warning" /></span> :
            item.pinned && <Icon name="pin" />}
            <strong>{item.title}</strong>
            {day && <time dateTime={day}>{day === today ? "Today" : day.slice(0, 4) === today.slice(0, 4)
              ? shortDate.format(new Date(item.created!)) : fullDate.format(new Date(item.created!))}</time>}
          </span>
          <small className={item.problem ? "notes-alert" : ""}>{item.unreadable ? "Couldn’t read this file" : item.problem ? "Check the top of the file" :
            item.preview}</small>
        </>;
        if (actions) return <div key={item.id} role="listitem" aria-current={selected === index}
          aria-posinset={index + 1} aria-setsize={items.length} className="notes-row" style={style}>
          <button className="notes-preview" title={item.title} onClick={() => choose(index, true)}>{preview}</button>
          <div className="notes-trash-actions">{actions(item)}</div>
        </div>;
        return <div key={item.id} id={"note-row-" + index} role="option" aria-selected={selected === index}
          aria-posinset={index + 1} aria-setsize={items.length} title={item.title}
          className="notes-row" style={style} onClick={() => choose(index, true)}>{preview}</div>;
      })}
    </div>
  </div>;
}
