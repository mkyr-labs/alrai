import { useState } from "react";
import { modes, type Mode, type useAppearance } from "./appearance";
import { provider } from "./demo";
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

function Providers() {
  return (
    <>
      <p className="lead">This preview uses sample replies. No account is connected.</p>
      <section className="card">
        <h2>Your AI accounts</h2>
        <div className="preference">
          <span className="provider-icon"><Icon name="code" /></span>
          <div>
            <strong>{provider.name}</strong>
            <small>Use your ChatGPT plan through Codex</small>
          </div>
          <span className="connection"><i className="diamond" />{provider.status}</span>
        </div>
      </section>
    </>
  );
}

type SettingsProps = {
  section: Section;
  navigate: (id: Section) => void;
  appearance: Appearance;
};

export function Settings({ section, navigate, appearance }: SettingsProps) {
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
          : section === "providers" ? <Providers />
          : <div className="empty"><Icon name={current.icon} /><strong>Coming later</strong>{current.hint}</div>}
      </div>
    </section>
  );
}
