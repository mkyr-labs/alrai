import { lazy, Suspense, useEffect, useState } from "react";
import { useAppearance } from "./appearance";
import { Chat } from "./Chat";
import { Home } from "./Home";
import { Approvals, Memory } from "./Memory";
import { Icon } from "./Icon";
import { day, tabs, useModel } from "./model";
import { initialSearch, isSection, pages, sections, type Page } from "./navigation";
import { Palette } from "./Palette";
import { Editor } from "./Review";
import manifest from "@alrai/planner/manifest";
import { planLimit } from "@alrai/ai/catalog";
import { ManageUsage } from "./SignIn";
import { Settings } from "./Settings";

// Only bundled screens are loadable. No arbitrary path or module from IPC.
const screens = { "@alrai/planner/screen": lazy(() => import("@alrai/planner/screen")) };
const Planner = screens[manifest.screen as keyof typeof screens];

export function App() {
  const appearance = useAppearance();
  const model = useModel();
  const { data, page, navigate, display, setDisplay, showChat, error, setError } = model;
  const [search, setSearch] = useState(initialSearch);
  const settings = isSection(page);
  const full = display === "full";
  const closed = display === "closed";
  const panelLabel = closed ? "Open assistant" : "Close assistant";

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!event.repeat && !document.querySelector("dialog.editor[open]")) setSearch(value => !value);
      }
    }
    window.addEventListener("keydown", shortcuts);
    return () => window.removeEventListener("keydown", shortcuts);
  }, []);

  if (!data) return <div className="card loading" role="status">{error || "Opening your memory…"}
    {error && <button className="btn" onClick={() => { setError(""); void model.refresh(); }}>Try again</button>}</div>;

  const hub = { ...model, data };
  const count = data.suggestions.length + data.plan.pending.length;
  const approvalLabel = count ? count + (count === 1 ? " change needs" : " changes need") + " your OK" : "No pending approvals";

  function railButton(id: Page | "settings" | "chat") {
    const name = id === "settings" ? "Settings" : id === "chat" ? "Chat" : pages[id].title;
    const active = full ? id === "chat" : id === "settings" ? settings : id === page;
    return (
      <button className="icon-button" aria-label={name} title={name} aria-current={active ? "page" : undefined}
        onClick={() => id === "chat" ? showChat() : navigate(id === "settings" ? "appearance" : id)}>
        <Icon name={id} />
      </button>
    );
  }

  return (
    <div className="shell" data-ready={hub.ready}>
      <nav className="rail" aria-label="Alrai">
        <div className="brand" title="Alrai"><Icon name="star" /></div>
        {railButton("home")}
        {railButton("chat")}
        {railButton("memory")}
        {railButton("planner")}
        <hr />
        {railButton("plugins")}
        <div className="space" />
        {railButton("settings")}
        <button className="ai-status" title={hub.status} aria-label={hub.status}
          onClick={() => navigate("providers")}><i className="diamond" /></button>
      </nav>
      <header className="top">
        <div className="crumb">
          <b>{full ? "Chat" : settings ? "Settings" : pages[page].title}</b>
          {!full && page === "planner" && <><span>/</span><span>{hub.planView}</span></>}
          {!full && (settings || page === "memory") &&
            <><span>/</span><span>{settings ? sections[page].title : tabs[hub.tab]}</span></>}
        </div>
        <button className="search" onClick={() => setSearch(true)} aria-haspopup="dialog" aria-keyshortcuts="Control+k">
          <Icon name="search" /><span>Search everything or ask Alrai</span><kbd className="key">Ctrl K</kbd>
        </button>
        <div className="tools">
          <button className="icon-button" aria-label={approvalLabel} title={approvalLabel} aria-current={page === "approvals" && !full ? "page" : undefined} onClick={() => navigate("approvals")}>
            <Icon name="approvals" />{count > 0 && <span className="badge">{count}</span>}
          </button>
          <button className="icon-button" aria-label={panelLabel} title={panelLabel} aria-expanded={!closed}
            onClick={() => setDisplay(closed ? "panel" : "closed")}><Icon name="panel" /></button>
        </div>
      </header>
      <main className={"workspace " + display}>
        {settings ? <Settings section={page} navigate={navigate} appearance={appearance} hub={hub} />
          : page === "home" ? <Home hub={hub} />
          : page === "approvals" ? <Approvals hub={hub} />
          : page === "memory" ? <Memory hub={hub} />
          : page === manifest.id && Planner ? <Suspense fallback={<section className="card loading">Opening Planner…</section>}>
              {data.planError ? <section className="card placeholder"><p>{data.planError}</p>
                <button className="btn" onClick={model.refresh}>Try again</button></section>
              : <Planner plan={data.plan} at={data.at} selected={hub.planDay} select={hub.setPlanDay}
                mode={hub.planView} switchMode={hub.setPlanView} focus={hub.planFocus} Editor={Editor}
                busy={hub.busy} open={hub.setPlanFocus} close={() => hub.setPlanFocus(undefined)}
                toggle={hub.toggleTask}
                save={async change => {
                  const result = await window.alrai.plan(change);
                  if (result && change.command !== "delete" && (change.command !== "edit" || result.repeat === "none")) {
                    hub.setPlanDay(result.day === day(data.at) ? "" : result.day);
                    if (!result.day) hub.setPlanView("To-dos");
                  }
                  await hub.refresh();
                  hub.setNotice(change.command === "delete" ? "Deleted." : "Saved to Planner.");
                }} />}
            </Suspense>
          : <section className="card placeholder"><h1 className="page-title">{pages[page].title}</h1>
              <div className="empty"><Icon name={page} /><strong>{pages[page].heading}</strong>{pages[page].hint}</div>
            </section>}
        <Chat hub={hub} />
      </main>
      {search && <Palette close={() => setSearch(false)} navigate={navigate} hub={hub} />}
      {hub.reminders.length > 0 && <aside className="toast reminder" aria-label="Planner reminder">
        <span role="status"><b>Reminder</b>{"\n"}{hub.reminders[0]?.body}</span>
        <button className="btn" onClick={hub.dismissReminder}>Dismiss{hub.reminders.length > 1 && " · " + hub.reminders.length}</button>
      </aside>}
      {error ? <div role="alert" className="toast">{error}
        {error.includes(planLimit) && <ManageUsage hub={hub} primary />}
        <button className="btn" onClick={() => setError("")}>Close</button></div>
        : hub.notice && <div role="status" className="toast"><Icon name="check" />{hub.notice}
            {hub.undo && <button className="btn" disabled={hub.busy} onClick={() => hub.toggleTask(hub.undo!, true)}>Undo</button>}
          </div>}
    </div>
  );
}
