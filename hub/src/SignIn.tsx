import { useEffect, useRef, useState } from "react";
import { providers, type Readiness, type Settings } from "../shared";
import { errorText, type Hub } from "./model";

export function ManageUsage({ hub, primary = false }: { hub: Hub; primary?: boolean }) {
  return <button type="button" className={primary ? "btn primary" : "usageLink"}
    onClick={() => window.alrai.manageUsage().catch(() => hub.setError("Couldn’t open ChatGPT usage settings."))}>
    Manage usage
  </button>;
}

export function ProviderStatus({ hub }: { hub: Hub }) {
  const plan = hub.ready && hub.data.settings.provider === "chatgpt";
  return <div className="providerStatus">
    <button className="chat-status" onClick={() => hub.navigate("providers")}>
      <i className="diamond" />{plan ? "Using ChatGPT plan" : hub.status}
    </button>
    {plan && <ManageUsage hub={hub} />}
  </div>;
}

type LoginProps = {
  hub: Hub;
  id: "chatgpt" | "openrouter";
  state: Readiness | "Checking…";
  changed: (status: Readiness, next?: Settings) => void;
};

export function SignIn({ hub, id, state, changed }: LoginProps) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState(false);
  const redirect = useRef<HTMLInputElement>(null);
  const welcome = useRef<HTMLDialogElement>(null);
  const signedIn = state === "Ready" || state === "Key rejected" || state === "Sign in again";
  useEffect(() => {
    if (pending) return () => { void window.alrai.loginRedirect().catch(() => {}); };
  }, [pending]);

  async function login() {
    setPending(true);
    setProblem("");
    setCopied(false);
    const ok = await hub.change(async () => {
      const next = await window.alrai.login(id);
      changed("Ready", next);
    }, "", setProblem);
    setPending(false);
    if (ok && id === "chatgpt" && !localStorage.getItem("alrai-chatgpt-welcome")) {
      welcome.current?.showModal();
      localStorage.setItem("alrai-chatgpt-welcome", "seen");
    }
    hub.recheck();
  }

  async function logout() {
    setProblem("");
    await hub.change(async () => {
      const revoked = await window.alrai.logout(id);
      changed("Not set");
      if (!revoked) setProblem("Signed out here. Couldn’t confirm remote sign-out. Disconnect Alrai in ChatGPT settings.");
    }, "Signed out on this PC", setProblem);
    hub.recheck();
  }

  async function submit() {
    const field = redirect.current;
    if (!field?.value.trim()) return;
    const url = field.value;
    field.value = "";
    try { await window.alrai.loginRedirect(url); }
    catch (error) { setProblem(errorText(error)); }
  }

  return <div className="signIn">
    {id === "chatgpt"
      ? <p>Chat and memory use your ChatGPT plan or credits. Alrai is free and can’t read your ChatGPT history.</p>
      : <p>Use your OpenRouter credits. Sign in or paste your own API key below.</p>}
    {pending ? <>
      <p>Approve Alrai in your browser. On a phone, open the sign-in link and copy the final redirect URL, even if the page won’t load.</p>
      <label>Paste the final redirect URL here. Keep it private.
        <input ref={redirect} type="password" autoComplete="off" spellCheck={false}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void submit(); } }} />
      </label>
      <div className="providerActions">
        <button type="button" className="btn primary" onClick={submit}>Finish sign-in</button>
        <button type="button" className="btn" onClick={async () => {
          try { await window.alrai.copyLoginLink(); setProblem(""); setCopied(true); }
          catch (error) { setProblem(errorText(error)); }
        }}>{copied ? "Link copied" : "Copy sign-in link"}</button>
        <button type="button" className="btn" onClick={() => window.alrai.loginRedirect()}>Cancel</button>
      </div>
    </> : <div className="providerActions">
      {signedIn ? <>
        {id === "chatgpt" && <ManageUsage hub={hub} />}
        <button className="btn" type="button" disabled={hub.busy} onClick={logout}>Sign out</button>
      </> : <button className="btn primary" type="button" disabled={hub.busy || state === "Checking…"}
        data-oai-siwc-button={id === "chatgpt" ? "" : undefined} onClick={login}>
        Sign in with {providers[id]}
      </button>}
    </div>}
    {state === "Sign in again" && <p role="alert">Couldn’t open this sign-in. Sign out here, then reconnect.</p>}
    {problem && <p role="alert">{problem}</p>}
    <dialog className="card editor" ref={welcome}>
      <h2>You’re using your ChatGPT plan</h2>
      <p>Chat and memory in Alrai count toward your plan or credits. Manage your usage and limits in ChatGPT settings.</p>
      <div className="providerActions">
        <button className="btn primary" type="button" onClick={() => welcome.current?.close()}>Got it</button>
        <ManageUsage hub={hub} />
      </div>
    </dialog>
  </div>;
}
