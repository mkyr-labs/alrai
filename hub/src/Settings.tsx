import { useState } from "react";
import { modes, type Mode, type useAppearance } from "./appearance";
import { providers } from "../shared";
import type { Hub } from "./model";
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
  const local = settings.provider === "local";
  const descriptions = {
    claude: "Use your installed, signed-in copy of Claude Code.",
    codex: "Use Codex with your OpenAI login.",
    local: "Use a model already running on this PC.",
  };
  return (
    <form onSubmit={event => {
      event.preventDefault();
      void hub.change(() => window.alrai.configure(settings), "Provider saved");
    }}>
      <p className="lead">{hub.data.needsChoice ? "Check your provider and save it before sending a message." : hub.status}</p>
      <section className="card">
        <h2>Choose who answers</h2>
        {(Object.keys(providers) as (keyof typeof providers)[]).map(provider =>
          <label key={provider} className="preference provider">
            <input type="radio" name="provider" checked={settings.provider === provider}
              onChange={() => setSettings({ ...settings, provider })} />
            <div><strong>{providers[provider]}</strong><small>{descriptions[provider]}</small></div>
            {!hub.data.needsChoice && provider === hub.data.settings.provider && <span className="connection">In use</span>}
          </label>)}
      </section>
      {local && <section className="card server">
        <label>Server address<input required value={settings.server} onChange={event => setSettings({ ...settings, server: event.target.value })} /></label>
        <label>Model name<input required value={settings.model} onChange={event => setSettings({ ...settings, model: event.target.value })} /></label>
      </section>}
      <p className="lead">{local ? "Start llama-server separately. Chat and memory stay on this PC."
        : "Your message, recent replies and relevant memories go to " + (settings.provider === "codex" ? "OpenAI" : "Anthropic") + ". Your plan’s usage limits apply."}</p>
      <button className="btn primary" disabled={hub.busy}>Save provider</button>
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
        {section === "appearance" ? <AppearancePage {...appearance} />
          : section === "providers" ? <Providers hub={hub} />
          : <div className="empty"><Icon name={current.icon} /><strong>Coming later</strong>{current.hint}</div>}
      </div>
    </section>
  );
}
