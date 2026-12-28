import { memo, type ReactNode } from "react";

// A local reading view. Pass text to React, never load embedded HTML or remote images.
function inline(line: string) {
  return line.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/).map((part, i) => {
    if (!(i % 2)) return part;
    if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    return <em key={i}>{part.slice(1, -1)}</em>;
  });
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    if (line.startsWith("```")) {
      const first = i + 1;
      while (++i < lines.length && !lines[i].startsWith("```")) {}
      blocks.push(<pre key={i}>{lines.slice(first, i).join("\n")}</pre>);
    } else if (heading) {
      blocks.push(<h3 key={i} className={heading[1].length > 2 ? "minor" : ""}>{inline(heading[2])}</h3>);
    } else if (/^---+$/.test(line)) {
      blocks.push(<hr key={i} />);
    } else if (line.startsWith("> ")) {
      blocks.push(<blockquote key={i}>{inline(line.slice(2))}</blockquote>);
    } else if (/^[-*+]\s/.test(line)) {
      const list = [<li key={i}>{inline(line.slice(2))}</li>];
      while (i + 1 < lines.length && /^[-*+]\s/.test(lines[i + 1])) {
        i++;
        list.push(<li key={i}>{inline(lines[i].slice(2))}</li>);
      }
      blocks.push(<ul key={i}>{list}</ul>);
    } else {
      blocks.push(<p key={i}>{inline(line)}</p>);
    }
  }
  return <div className="notes-markdown">{blocks}</div>;
});
