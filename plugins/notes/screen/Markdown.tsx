import type { ReactNode } from "react";

type Props = {
  title: string;
  text: string;
  busy: boolean;
  openLink: (url: string) => void;
  toggle?: (text: string) => void;
};

function listItem(line: string) {
  const match = /^([ \t]*)(?:(\d+)[.)]|[-*+])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line.trimEnd());
  if (!match) return;
  const [, space, number, check, text] = match;
  return { indent: Math.min(32, space.replaceAll("\t", "    ").length), number, check, text };
}
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());

// Render text through React. Never load embedded HTML or remote images.
export function Markdown({ title, text, busy, openLink, toggle }: Props) {
  function inline(line: string) {
    return line.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|(?<!\w)_[^_]+_(?!\w)|\[[^[\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>]*[^\s<>.,!?:;)])/i).map((part, i) => {
      if (!(i % 2)) return part;
      if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
      if (part.startsWith("*") || part.startsWith("_")) return <em key={i}>{part.slice(1, -1)}</em>;
      if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
      const link = /^\[([^\]]+)\]\((.+)\)$/.exec(part);
      const url = link?.[2] ?? part;
      return <a key={i} href={url} title={url} onClick={event => {
        event.preventDefault();
        openLink(url);
      }}>{link?.[1] ?? url}</a>;
    });
  }

  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  function tick(index: number, checked: boolean) {
    const changed = [...lines];
    changed[index] = changed[index].replace(/\[[ xX]\]/, checked ? "[x]" : "[ ]");
    toggle?.(changed.join("\n"));
  }
  function renderList(start: number, first: NonNullable<ReturnType<typeof listItem>>): { block: ReactNode; next: number } {
    let next = start;
    const entries: ReactNode[] = [];
    while (next < lines.length) {
      const row = listItem(lines[next]);
      if (!row || row.indent !== first.indent || !!row.number !== !!first.number) break;
      const index = next++;
      const label = inline(row.text);
      const children: ReactNode[] = [];
      while (next < lines.length) {
        const child = listItem(lines[next]);
        if (!child || child.indent <= first.indent) break;
        const nested = renderList(next, child);
        children.push(nested.block);
        next = nested.next;
      }
      entries.push(<li key={index}>{row.check === undefined ? label :
        <label><input type="checkbox" checked={row.check !== " "} disabled={!toggle} aria-disabled={busy || !toggle}
          onChange={event => { if (!busy) tick(index, event.target.checked); }} />{label}</label>}{children}</li>);
    }
    const block = first.number ? <ol key={start} start={Number(first.number)}>{entries}</ol> : <ul key={start}>{entries}</ul>;
    return { block, next };
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (!line) continue;
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    const list = listItem(line);
    const first = i;
    if (line.startsWith("```")) {
      while (++i < lines.length && !lines[i].startsWith("```")) {}
      blocks.push(<pre key={first}>{lines.slice(first + 1, i).join("\n")}</pre>);
    } else if (heading) {
      blocks.push(<h3 key={i} aria-level={heading[1].length + 2} data-level={heading[1].length}>{inline(heading[2])}</h3>);
    } else if (/^---+$/.test(line)) {
      blocks.push(<hr key={i} />);
    } else if (line.startsWith("> ")) {
      blocks.push(<blockquote key={i}>{inline(line.slice(2))}</blockquote>);
    } else if (list) {
      const { block, next } = renderList(i, list);
      blocks.push(block);
      i = next - 1;
    } else if (line.includes("|") && lines[i + 1]?.includes("|")
        && cells(line).length === cells(lines[i + 1]).length && cells(lines[i + 1]).every(s => /^:?-{2,}:?$/.test(s))) {
      const titles = cells(line);
      const rows = [];
      i++;
      while (lines[i + 1]?.includes("|")) {
        const row = cells(lines[i + 1]);
        if (row.length > titles.length) break;
        i++;
        rows.push(<tr key={i}>{titles.map((_, j) => <td key={j}>{inline(row[j] ?? "")}</td>)}</tr>);
      }
      blocks.push(<div className="notes-table" key={first}><table>
        <thead><tr>{titles.map((cell, j) => <th key={j} scope="col">{inline(cell)}</th>)}</tr></thead>
        <tbody>{rows}</tbody>
      </table></div>);
    } else if (i !== 0 || line !== title || /https?:\/\//i.test(line)) {
      // Quick capture keeps the first line in the file. Show it as the title only.
      blocks.push(<p key={i}>{inline(line)}</p>);
    }
  }
  return blocks.length ? <div className="notes-markdown">{blocks}</div> : null;
}
