import { useEffect, useRef, useState } from "react";
import { SignIn } from "./SignIn";
import { apiProviders, isApi, signIns } from "@alrai/ai/catalog";
import { modes, type Mode, type useAppearance } from "./appearance";
import { available, providers, unavailable, type Readiness } from "../shared";
import { errorText, type Hub } from "./model";
import { Icon, type IconName } from "./Icon";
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
  const subscription = provider === "chatgpt" || provider === "openrouter";
  const [choices, setChoices] = useState<{ id: string; label: string }[]>([]);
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
        if (provider === "chatgpt" && status === "Ready") {
          const options = await window.alrai.planModels();
          if (!active) return;
          setChoices(options?.choices ?? []);
          if (options) setSettings(old => {
            const ids = options.choices.map(item => item.id);
            return old.planModels && ids.includes(old.planModels.chat) && ids.includes(old.planModels.memory)
              ? old : { ...old, planModels: options.names };
          });
        }
        setState(status);
        if (available(status)) hub.setError(old => old === unavailable(provider) ? "" : old);
      } catch (error) {
        if (active) {
          setState(provider === "chatgpt" ? "Sign in again" : api ? "Not set" : local ? "Not running" : "Not found");
          if (api || subscription) setProblem(errorText(error));
        }
      }
    }, 250);
    return () => { active = false; clearTimeout(handle); };
  }, [provider, server, model, hub.readiness]);
  useEffect(() => { recheck(); }, [recheck]);
  const descriptions = {
    chatgpt: "For eligible ChatGPT Plus and Pro accounts.",
    claude: "Use your installed copy of Claude Code.",
    codex: "Use your installed copy of Codex.",
    local: "Use a model already running on this PC.",
    openai: "Use your own OpenAI API key.",
    anthropic: "For business use (Anthropic's commercial terms)",
    openrouter: "18+. Each model's own terms still apply.",
  };
  const others = (Object.keys(providers) as (keyof typeof providers)[]).filter(id => !signIns.some(s => s === id));
  function group(title: string, ids: readonly (keyof typeof providers)[]) {
    return <section className="card" aria-label={title}>
      <h2>{title}</h2>
      {ids.map(key =>
        <label key={key} className="preference provider">
          <input type="radio" name="provider" value={key} disabled={hub.busy} checked={key === provider}
            onChange={() => {
              hub.setError("");
              setProblem("");
              setState("Checking…");
              setSettings({ ...hub.data.settings, provider: key });
            }} />
          <div><strong>{providers[key]}</strong>
            {key !== "codex" && key !== "chatgpt" && key !== "openrouter" &&
              <span className="tag">{key === "claude" ? "Recommended" : isApi(key) ? "API key" : "Advanced"}</span>}
            <small>{descriptions[key]}</small>
          </div>
          {key === provider && <span className="connection" role="status" data-ready={available(status)}>
            <i className="diamond" />{status}</span>}
          {hub.ready && key === hub.data.settings.provider && <span className="connection">In use</span>}
        </label>)}
    </section>;
  }
  return (
    <form className="providers" onSubmit={async event => {
      event.preventDefault();
      if (hub.busy || (provider === "chatgpt" && state !== "Ready")) return;
      const key = keyInput.current?.value;
      if (keyInput.current) keyInput.current.value = "";
      setProblem("");
      const saved = await hub.change(() => window.alrai.configure(settings, key),
        "Provider saved", api || subscription ? setProblem : hub.setError);
      if (saved) setState(local || api || subscription ? "Ready" : "Found");
      recheck();
    }}>
      <p className="lead" role="status">{hub.setupNeeded && hub.draft.trim() && !hub.ready
        ? <strong>Set up an AI first. Your message is saved.</strong>
        : "Choose who answers your messages and reads relevant memories."}</p>
      {group("Subscriptions / sign-ins", signIns)}
      {!subscription && group("Other providers", others)}
      <section className="card steps">
        <div className="stepHeading">
          <h2>{subscription ? providers[provider] : "How to set up " + providers[provider]}</h2>
          {provider === "chatgpt" && state === "Ready" && <button className="btn" type="button" disabled={hub.busy}
            onClick={async () => {
              setProblem("");
              await hub.change(async () => {
                const options = await window.alrai.planModels(true);
                if (options) {
                  setChoices(options.choices);
                  setSettings({ ...settings, planModels: options.names });
                }
              }, "", setProblem);
            }}>Refresh models</button>}
          {!local && provider !== "chatgpt" && <button className="btn" type="button" onClick={async () => {
            try { await window.alrai.openInstall(provider); }
            catch (e) { hub.setError(errorText(e)); }
          }}>{api ? "Get a key" : "Open install page"}</button>}
        </div>
        {subscription && <SignIn hub={hub} key={provider} id={provider} state={state} changed={(status, next) => {
          setProblem("");
          setState(status);
          if (next) setSettings(next);
          if (keyInput.current) keyInput.current.value = "";
        }} />}
        {provider === "chatgpt" ? <>
          {problem && <p role="alert">{problem}</p>}
          {state === "Ready" && <div className="server planModels">
            {(["chat", "memory"] as const).map(task => <label key={task}>
              {task === "chat" ? "Chat model" : "Memory model"}
              <select value={settings.planModels?.[task]} disabled={hub.busy}
                onChange={event => setSettings({ ...settings, planModels: { ...settings.planModels!, [task]: event.target.value } })}>
                {choices.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>)}
          </div>}
        </> : api ? <>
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
      {provider !== "chatgpt" && <p className="lead">{local ? "Chat and memory stay on this PC. Alrai doesn’t start the server."
        : api ? "Chat and relevant memories go to " + providers[provider] + ". API usage may cost money."
        : "Chat and relevant memories go to " + (provider === "codex" ? "OpenAI." : "Anthropic.") +
          (state === "Found" ? " Alrai found the program. Sign-in hasn’t been checked." : "")}</p>}
      {(provider !== "chatgpt" || state === "Ready") && <div className="providerActions">
        <button className="btn primary" disabled={hub.busy}>{hub.busy ? "Checking…" : "Save provider"}</button>
        {hub.ready && hub.data.settings.provider === provider &&
          <button className="btn" type="button" onClick={() => hub.showChat()}>Go to chat</button>}
        {api && provider !== "openrouter" && (state === "Ready" || state === "Key rejected") &&
          <button type="button" className="btn" disabled={hub.busy} onClick={async () => {
            if (await hub.change(() => window.alrai.forgetKey(provider), "Key removed from this PC")) {
              if (keyInput.current) keyInput.current.value = "";
              setProblem("");
              setState("Not set");
              recheck();
            }
          }}>Remove saved key</button>}
      </div>}
      {subscription && group("Other providers", others)}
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
  const { plugins, pending } = hub.data;
  const rows: { id: Section; title: string; icon: IconName; group: string; hint: string; path?: string }[] = [
    ...sectionIds.map(id => ({ ...sections[id], id })),
    ...plugins.map(p => ({ id: `settings/${p.id}` as const, title: p.name, icon: "manage" as const,
      path: p.icon, group: "Plugins", hint: p.version })),
  ];
  const matches = rows.filter(({ group, title, hint }) =>
    (group + " " + title + " " + hint).toLowerCase().includes(search.trim().toLowerCase()));
  const current = rows.find(row => row.id === section);
  const plugin = plugins.find(p => section === "settings/" + p.id);
  const waiting = pending.filter(request => request.plugin === plugin?.id).length;

  return (
    <section className="card settings" aria-label="Settings">
      <nav aria-label="Settings sections">
        <h2>Settings</h2>
        <input type="search" aria-label="Search settings" placeholder="Search settings"
          value={search} onChange={event => setSearch(event.target.value)} />
        {matches.map(({ id, title, icon, group, path }, i) => {
          return (
            <div key={id}>
              {group && (i === 0 || matches[i - 1].group !== group) && <h3>{group}</h3>}
              <button aria-current={section === id ? "page" : undefined} onClick={() => navigate(id)}>
                <Icon name={icon} path={path} />{title}
              </button>
            </div>
          );
        })}
        {!matches.length && <p role="status">No matching settings.</p>}
      </nav>
      <div className="settings-content" key={section}>
        <select aria-label="Settings section" value={section}
          onChange={event => navigate(event.target.value as Section)}>
          {rows.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
        </select>
        <h1 className="page-title">{current?.title ?? sections.manage.title}</h1>
        {section === "appearance" ? <AppearancePage {...appearance} /> : section === "providers" ? <Providers hub={hub} />
          : <div className="providers">
            <p className="lead">{plugin ? "Changes requested in chat wait for your OK." : "Plugins installed on this computer."}</p>
            {!plugins.length && <p className="hint">No plugins installed.</p>}
            <section className="card">
              {(plugin ? [plugin] : plugins).map(p => <div key={p.id} className="preference">
                <span className="provider-icon"><Icon name="manage" path={p.icon} /></span>
                <div><strong>{p.name}</strong><small>Version {p.version}{p.chat && " · Available in chat"}</small></div>
                {!plugin && <button className="btn" onClick={() => navigate(`settings/${p.id}`)}>Details</button>}
                {p.screen && <button className={plugin ? "btn primary" : "btn"}
                  onClick={() => hub.navigate(`plugin/${p.id}`)}>Open {p.name}</button>}
                {!p.screen && p.chat && <button className={plugin ? "btn primary" : "btn"}
                  onClick={() => hub.showChat()}>Open chat</button>}
              </div>)}
              {plugin && <div className="preference">
                <div><strong>Needs your OK</strong><small>{waiting ? waiting + (waiting === 1 ? " change" : " changes") + " waiting" : "Nothing waiting"}</small></div>
                {waiting > 0 && <button className="btn" onClick={() => hub.navigate("approvals")}>Review changes</button>}
              </div>}
            </section>
          </div>}
      </div>
    </section>
  );
}
