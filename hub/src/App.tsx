import { useEffect, useRef, useState } from "react";
import { useAppearance } from "./appearance";
import { Chat } from "./Chat";
import { useDemoChat } from "./demo";
import { Icon } from "./Icon";
import { initialChat, initialPage, initialSearch, isSection, pages, sections, type Destination, type Page } from "./navigation";
import { Palette } from "./Palette";
import { Settings } from "./Settings";

function Placeholder({ page }: { page: Page }) {
  const { title, heading, hint } = pages[page];
  return (
    <section className="card placeholder">
      <h1 className="page-title">{page === "home" ? "Overview" : title}</h1>
      <div className="empty">
        <Icon name={page} />
        {page !== "home" && <strong>{heading}</strong>}
        {hint}
      </div>
    </section>
  );
}

export function App() {
  const appearance = useAppearance();
  const chat = useDemoChat();
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [page, setPage] = useState(initialPage);
  const [display, setDisplay] = useState<"closed" | "panel" | "full">(initialChat);
  const [search, setSearch] = useState(initialSearch);
  const [notice, setNotice] = useState("");
  const settings = isSection(page);
  const title = settings ? "Settings" : pages[page].title;
  const full = display === "full";
  const closed = display === "closed";
  const panelLabel = closed ? "Open assistant" : "Close assistant";
  const approvalLabel = chat.pending ? "1 change needs your OK" : "No pending approvals";

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!event.repeat) setSearch(value => !value);
      }
    }
    window.addEventListener("keydown", shortcuts);
    return () => window.removeEventListener("keydown", shortcuts);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timeout);
  }, [notice]);

  function navigate(id: Destination) {
    if (window.innerWidth <= 700) setDisplay("closed");
    else if (isSection(id) !== settings) setDisplay(settings ? "panel" : "closed");
    else if (full) setDisplay("panel");
    setPage(id);
  }

  function showApproval() {
    if (!chat.pending) {
      setNotice("No changes need your OK.");
      return;
    }
    if (closed) setDisplay("panel");
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".approval")?.focus());
  }

  function ask(text: string) {
    if (text) setDraft(previous => previous ? previous + "\n" + text : text);
    if (closed) setDisplay("panel");
    requestAnimationFrame(() => input.current?.focus());
  }

  function railButton(id: Page | "settings") {
    const name = id === "settings" ? "Settings" : pages[id].title;
    const active = !full && (id === "settings" ? settings : id === page);
    return (
      <button className="icon-button" aria-label={name} title={name} aria-current={active ? "page" : undefined}
        onClick={() => navigate(id === "settings" ? "appearance" : id)}>
        <Icon name={id} />
      </button>
    );
  }

  const voice = () => navigate("voice");
  return (
    <div className="shell">
      <nav className="rail" aria-label="Alrai">
        <div className="brand" title="Alrai"><Icon name="star" /></div>
        {railButton("home")}
        {railButton("memory")}
        {railButton("planner")}
        <hr />
        {railButton("plugins")}
        <div className="space" />
        {railButton("settings")}
        <button className="ai-status" title="Codex · Demo" aria-label="AI status · Codex demo"
          onClick={() => navigate("providers")}><i className="diamond" /></button>
      </nav>
      <header className="top">
        <div className="crumb">
          <b>{full ? "Chat" : title}</b>
          {settings && !full && <><span>/</span><span>{sections[page].title}</span></>}
        </div>
        <button className="search" onClick={() => setSearch(true)} aria-haspopup="dialog" aria-keyshortcuts="Control+k">
          <Icon name="search" /><span>Search everything or ask Alrai</span><kbd className="key">Ctrl K</kbd>
        </button>
        <div className="tools">
          <button className="icon-button" aria-label={approvalLabel} title={approvalLabel} onClick={showApproval}>
            <Icon name="approvals" />{chat.pending && <span className="badge">1</span>}
          </button>
          <button className="icon-button" aria-label="Voice settings" title="Voice settings" onClick={voice}>
            <Icon name="voice" />
          </button>
          <button className="icon-button" aria-label={panelLabel} title={panelLabel} aria-expanded={!closed}
            onClick={() => setDisplay(closed ? "panel" : "closed")}><Icon name="panel" /></button>
        </div>
      </header>
      <main className={"workspace " + display}>
        {settings
          ? <Settings section={page} navigate={navigate} appearance={appearance} />
          : <Placeholder page={page} />}
        <Chat chat={chat} display={display} context={title} input={input} draft={draft} onDraft={setDraft}
          voice={voice} toggleSize={() => setDisplay(full ? "panel" : "full")} />
      </main>
      {search && <Palette close={() => setSearch(false)} navigate={navigate} ask={ask} />}
      {notice && <div role="status" className="toast"><Icon name="check" />{notice}</div>}
    </div>
  );
}
