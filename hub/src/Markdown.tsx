import type { ReactNode } from "react";

// Only create known text elements. HTML, images and link targets never become DOM attributes.
const token = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|~~[^~\n]+~~|!?\[[^\]\n]+\]\([^)\n]+\))/g;

function label(text: string) {
  const match = text.match(/^!?\[([^\]]+)\]\((.+)\)$/);
  return match ? match[1] + " (" + match[2] + ")" : text;
}

export function plain(text: string) {
  return text.replace(/^`{3}.*$|^\s*(?:#{1,6}|>|[-+*])\s+/gm, "")
    .replace(token, part => part.startsWith("[") || part.startsWith("!") ? label(part) :
      part.slice(part[0] === part[1] ? 2 : 1, part[0] === part[1] ? -2 : -1))
    .replace(/\s+/g, " ").trim();
}

function inline(text: string) {
  return text.split(token).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith("~~")) return <s key={i}>{part.slice(2, -2)}</s>;
    if (part.startsWith("**") || part.startsWith("__")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("*")) return <em key={i}>{part.slice(1, -1)}</em>;
    return label(part);
  });
}

export function Markdown({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (line.startsWith("```")) {
      const start = ++i;
      while (i < lines.length && !lines[i].startsWith("```")) i++;
      blocks.push(<pre key={start - 1}><code>{lines.slice(start, i).join("\n")}</code></pre>);
    } else if (/^#{1,6}\s/.test(line)) {
      blocks.push(<h3 key={i}>{inline(line.replace(/^#+\s+/, ""))}</h3>);
    } else if (/^>\s/.test(line)) {
      blocks.push(<blockquote key={i}>{inline(line.slice(2))}</blockquote>);
    } else {
      const ordered = /^\s*\d+[.)]\s+/;
      const bullet = /^\s*[-+*]\s+/;
      const list = ordered.test(line) ? ordered : bullet.test(line) ? bullet : null;
      if (!list) { blocks.push(<p key={i}>{inline(line)}</p>); continue; }
      const items = [];
      while (i < lines.length && list.test(lines[i])) {
        items.push(<li key={i}>{inline(lines[i].replace(list, ""))}</li>);
        i++;
      }
      i--;
      blocks.push(list === ordered ? <ol key={i} start={parseInt(line, 10)}>{items}</ol> : <ul key={i}>{items}</ul>);
    }
  }
  return <div className="reply">{blocks}</div>;
}
