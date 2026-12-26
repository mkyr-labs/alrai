import { useEffect, useRef, useState } from "react";
import { apiProviders, isApi } from "@alrai/ai/catalog";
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
  const keyInput = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const { provider, server, model, models } = settings;
  const api = isApi(provider);
  const status = problem.startsWith("Key rejected") ? "Key rejected" : state;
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
      } catch (error) {
        if (active) {
          setState(api ? "Not set" : local ? "Not running" : "Not found");
          if (api) setProblem(errorText(error));
        }
      }
    }, 250);
    return () => { active = false; clearTimeout(handle); };
  }, [provider, server, model, hub.readiness]);
  useEffect(() => { recheck(); }, [recheck]);
  const descriptions = {
    claude: "Use your installed copy of Claude Code.",
    codex: "Use your installed copy of Codex.",
    local: "Use a model already running on this PC.",
    openai: "Use your own OpenAI API key.",
    anthropic: "For business use (Anthropic's commercial terms)",
    openrouter: "18+. Each model's own terms still apply.",
  };
  return (
    <form className="providers" onSubmit={async event => {
      event.preventDefault();
      const key = keyInput.current?.value;
      if (keyInput.current) keyInput.current.value = "";
      setProblem("");
      const saved = await hub.change(() => window.alrai.configure(settings, key),
        "Provider saved", api ? setProblem : hub.setError);
      if (saved) setState(local || api ? "Ready" : "Found");
      recheck();
    }}>
      <p className="lead" role="status">{hub.setupNeeded && hub.draft.trim() && !hub.ready
        ? <strong>Set up an AI first. Your message is saved.</strong>
        : "Choose who answers your messages and reads relevant memories."}</p>
      <section className="card">
        {(Object.keys(providers) as (keyof typeof providers)[]).map(key =>
          <label key={key} className="preference provider">
            <input type="radio" name="provider" disabled={hub.busy} checked={key === provider}
              onChange={() => {
                hub.setError("");
                setProblem("");
                setState("Checking…");
                setSettings({ ...hub.data.settings, provider: key });
              }} />
            <div><strong>{providers[key]}</strong>
              {key !== "codex" && <span className="tag">{key === "claude" ? "Recommended" : isApi(key) ? "API key" : "Advanced"}</span>}
              <small>{descriptions[key]}</small>
            </div>
            {key === provider && <span className="connection" role="status" data-ready={available(status)}>
              <i className="diamond" />{status}</span>}
            {hub.ready && key === hub.data.settings.provider && <span className="connection">In use</span>}
          </label>)}
      </section>
      <section className="card steps">
        <div className="stepHeading">
          <h2>How to set up {providers[provider]}</h2>
          {!local && <button className="btn" type="button" onClick={async () => {
            try { await window.alrai.openInstall(provider); }
            catch (e) { hub.setError(errorText(e)); }
          }}>{api ? "Get a key" : "Open install page"}</button>}
        </div>
        {api ? <>
          <p>Alrai encrypts your key on this PC. Only {providers[provider]} receives it.</p>
          <div className="server keys">
            <label key={provider}>API key
              <input ref={keyInput} type="password" autoComplete="new-password" spellCheck={false}
                disabled={hub.busy} onChange={() => setProblem("")}
                placeholder={state === "Ready" ? "Saved · Enter a new key to replace it" : "Paste your API key"} />
            </label>
            {problem && <span role="alert">{problem}</span>}
            {(["chat", "memory"] as const).map(task =>
              <label key={task}>{task === "chat" ? "Chat model" : "Memory model"}
                <input value={models[provider][task]} disabled={hub.busy} spellCheck={false}
                  placeholder={apiProviders[provider][task]}
                  onChange={event => {
                    setProblem("");
                    setSettings({ ...settings, models: {
                      ...models, [provider]: { ...models[provider], [task]: event.target.value },
                    } });
                  }} />
              </label>)}
          </div>
        </> : local ? <ol>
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
        : api ? "Chat and relevant memories go to " + providers[provider] + ". API usage may cost money."
        : "Chat and relevant memories go to " + (provider === "codex" ? "OpenAI." : "Anthropic.") +
          (state === "Found" ? " Alrai found the program. Sign-in hasn’t been checked." : "")}</p>
      <div className="providerActions">
        <button className="btn primary" disabled={hub.busy}>{hub.busy ? "Checking…" : "Save provider"}</button>
        {hub.ready && hub.data.settings.provider === provider &&
          <button className="btn" type="button" onClick={() => hub.showChat()}>Go to chat</button>}
        {api && (state === "Ready" || state === "Key rejected") &&
          <button type="button" className="btn" disabled={hub.busy} onClick={async () => {
            if (await hub.change(() => window.alrai.forgetKey(provider), "Key removed from this PC")) {
              if (keyInput.current) keyInput.current.value = "";
              setProblem("");
              setState("Not set");
              recheck();
            }
          }}>Remove saved key</button>}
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
