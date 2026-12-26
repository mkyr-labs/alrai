import { useEffect, useState } from "react";
import { modes, type Mode, type useAppearance } from "./appearance";
import { available, providers, unavailable, type Readiness } from "../shared";
import { errorText, type Hub } from "./model";
import { Icon } from "./Icon";
import { sections, sectionIds, type Section } from "./navigation";

type Appearance = ReturnType<typeof useAppearance>;

function AppearancePage({ mode, choose, saveError }: Appearance) {
  return (
    <>
      <p className="lead">How Alrai looks. Every plugin follows these choices.</p>
      <section className="card">
        <h2>Theme</h2>
        <figure>
          <div className="miniature" aria-hidden="true">
            <Icon name="star" />
            <span className="mini-page" />
            <span className="mini-chat" />
          </div>
          <figcaption>Katana</figcaption>
        </figure>
      </section>
      <section className="card preference">
        <div>
          <strong id="colour-mode">Light or dark</strong>
          <small>Match Windows follows your system’s light or dark setting.</small>
        </div>
        <div className="segments" role="radiogroup" aria-labelledby="colour-mode">
          {Object.entries(modes).map(([key, title]) => (
            <label key={key}>
              <input type="radio" name="mode" value={key} checked={mode === key}
                onChange={() => choose(key as Mode)} />
              {title}
            </label>
          ))}
        </div>
      </section>
      {saveError && <p role="alert">Couldn’t save this choice. It will last until you close this window.</p>}
    </>
  );
}

function Providers({ hub }: { hub: Hub }) {
  const [settings, setSettings] = useState(hub.data.settings);
  const [state, setState] = useState<Readiness | "Checking…">("Checking…");
  const { provider, server, model } = settings;
  const local = provider === "local";
  const { recheck } = hub;
  useEffect(() => {
    let active = true;
    setState("Checking…");
    const handle = setTimeout(async () => {
      try {
        const status = await window.alrai.providerStatus(settings);
        if (!active) return;
        setState(status);
        if (available(status)) hub.setError(old => old === unavailable(provider) ? "" : old);
      } catch { if (active) setState(local ? "Not running" : "Not found"); }
    }, 250);
    return () => { active = false; clearTimeout(handle); };
  }, [provider, server, model, hub.readiness]);
  useEffect(() => { recheck(); }, [recheck]);
  const descriptions = {
    claude: "Use your installed copy of Claude Code.",
    codex: "Use your installed copy of Codex.",
    local: "Use a model already running on this PC.",
  };
  return (
    <form className="providers" onSubmit={async event => {
      event.preventDefault();
      const saved = await hub.change(() => window.alrai.configure(settings), "Provider saved");
      if (saved) setState(local ? "Ready" : "Found");
      recheck();
    }}>
      <p className="lead" role="status">{hub.setupNeeded && hub.draft.trim() && !hub.ready
        ? <strong>Set up an AI first. Your message is saved.</strong>
        : "Choose who answers your messages and reads relevant memories."}</p>
      <section className="card">
        {(Object.keys(providers) as (keyof typeof providers)[]).map(key =>
          <label key={key} className="preference provider">
            <input type="radio" name="provider" checked={key === provider}
              onChange={() => { hub.setError(""); setSettings({ ...settings, provider: key }); }} />
            <div><strong>{providers[key]}</strong>
              {key !== "codex" && <span className="tag">{key === "claude" ? "Recommended" : "Advanced"}</span>}
              <small>{descriptions[key]}</small>
            </div>
            {key === provider && <span className="connection" role="status" data-ready={available(state)}>
              <i className="diamond" />{state}</span>}
            {hub.ready && key === hub.data.settings.provider && <span className="connection">In use</span>}
          </label>)}
      </section>
      <section className="card steps">
        <div className="stepHeading">
          <h2>How to set up {providers[provider]}</h2>
          {!local && <button className="btn" type="button" onClick={async () => {
            try { await window.alrai.openInstall(provider); }
            catch (e) { hub.setError(errorText(e)); }
          }}>Open install page</button>}
        </div>
        {local ? <ol>
          <li>Install llama.cpp and choose a compatible model.</li>
          <li>Start llama-server on this PC with the model loaded.</li>
          <li>Enter its address and model name below, then save.</li>
        </ol> : <>
          <p>{provider === "claude"
            ? "Claude Code is Anthropic’s coding assistant. Use Claude Pro, Max or Ultra, or your team’s Claude Code access."
            : "Codex is OpenAI’s coding assistant. Sign in with ChatGPT, even on the Free plan. Limits vary by plan."}</p>
          <ol>
            {state !== "Found" && <li>Open the install page and follow the steps for your computer.</li>}
            <li>Open Terminal, type <code>{provider}</code> and press Enter.</li>
            <li>{provider === "claude" ? "Sign in when prompted." : "Choose “Sign in with ChatGPT”."} Return here and save your choice.</li>
          </ol>
          {state === "Not found" && hub.error !== unavailable(provider) &&
            <p className="restartHint">Just installed it? Restart Alrai.</p>}
        </>}
        {local && <div className="server">
          <label>Server address<input required value={server} placeholder="http://127.0.0.1:9931"
            onChange={event => setSettings({ ...settings, server: event.target.value })} /></label>
          <label>Model name<input required value={model}
            onChange={event => setSettings({ ...settings, model: event.target.value })} /></label>
        </div>}
      </section>
      <p className="lead">{local ? "Chat and memory stay on this PC. Alrai doesn’t start the server."
        : "Chat and relevant memories go to " + (provider === "codex" ? "OpenAI." : "Anthropic.") +
          (state === "Found" ? " Alrai found the program. Sign-in hasn’t been checked." : "")}</p>
      <div className="providerActions">
        <button className="btn primary" disabled={hub.busy}>{hub.busy ? "Checking…" : "Save provider"}</button>
        {hub.ready && <button className="btn" type="button" onClick={() => hub.showChat()}>Go to chat</button>}
      </div>
    </form>
  );
}

type SettingsProps = {
  hub: Hub;
  section: Section;
  navigate: (id: Section) => void;
  appearance: Appearance;
};

export function Settings({ section, navigate, appearance, hub }: SettingsProps) {
  const [search, setSearch] = useState("");
  const matches = sectionIds.filter(id => {
    const { group, title, hint } = sections[id];
    return (group + " " + title + " " + hint).toLowerCase().includes(search.trim().toLowerCase());
  });
  const current = sections[section];

  return (
    <section className="card settings" aria-label="Settings">
      <nav aria-label="Settings sections">
        <h2>Settings</h2>
        <input type="search" aria-label="Search settings" placeholder="Search settings"
          value={search} onChange={event => setSearch(event.target.value)} />
        {matches.map((id, i) => {
          const { title, icon, group } = sections[id];
          return (
            <div key={id}>
              {group && (i === 0 || sections[matches[i - 1]].group !== group) && <h3>{group}</h3>}
              <button aria-current={section === id ? "page" : undefined} onClick={() => navigate(id)}>
                <Icon name={icon} />{title}
              </button>
            </div>
          );
        })}
        {!matches.length && <p role="status">No matching settings.</p>}
      </nav>
      <div className="settings-content" key={section}>
        <select aria-label="Settings section" value={section}
          onChange={event => navigate(event.target.value as Section)}>
          {sectionIds.map(id => <option key={id} value={id}>{sections[id].title}</option>)}
        </select>
        <h1 className="page-title">{current.title}</h1>
        {section === "appearance" ? <AppearancePage {...appearance} /> : <Providers hub={hub} />}
      </div>
    </section>
  );
}
