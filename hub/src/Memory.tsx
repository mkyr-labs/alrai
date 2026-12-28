import { useEffect, useState } from "react";
import { starters, type Page } from "../shared";
import { tabs, type Hub } from "./model";
import { AddAll, Editor, Review } from "./Review";
import { PluginReview } from "./Plugins";
import { Facts } from "./Facts";
import { Markdown } from "./Markdown";

function Setup({ hub }: { hub: Hub }) {
  const [starter, choose] = useState<keyof typeof starters>("Creator");
  const [title, setTitle] = useState("Business");
  return <div className="scroll"><form className="setup" onSubmit={event => {
    event.preventDefault();
    if (title.trim()) void hub.change(async () => hub.open(await window.alrai.setup(starter, title)), "Your Map is ready");
  }}>
    <h2>Set up your Map</h2>
    <p>Pick a starting point for your notes. You can rename pages and add branches later.</p>
    <div className="starters">
      {(Object.keys(starters) as (keyof typeof starters)[]).map(key =>
        <button type="button" className="card" key={key} aria-pressed={key === starter} onClick={() => {
          choose(key);
          setTitle(key === "Blank" ? "" : key === "Trader" ? "Trading" : "Business");
        }}>
          <strong>{key === "Blank" ? "Start blank" : key}</strong>
          <span>{starters[key].join(" · ") || "Just the main page"}</span>
        </button>)}
    </div>
    <label>Main field<input value={title} onChange={event => setTitle(event.target.value)}
      maxLength={64} placeholder="For example, Business" /></label>
    <div className="links">{starters[starter].map(child => <span key={child}>{child}</span>)}</div>
    <button className="btn primary" disabled={!title.trim() || hub.busy}>Create Map</button>
  </form></div>;
}

function Tree({ hub, selected }: { hub: Hub; selected: Page }) {
  const { pages } = hub.data;
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => {
    setCollapsed(old => old.filter(address => !selected.address.startsWith(address + "/")));
  }, [selected.address]);

  function draw(page: Page, level: number) {
    const key = page.address;
    const children = pages.filter(p => p.address.startsWith(key + "/") && !p.address.slice(key.length + 1).includes("/"));
    const folded = collapsed.includes(key);
    return <div key={key}>
      <div className={"branch" + (level ? "" : " root")} style={{ paddingLeft: 4 + level * 14 }}
        data-selected={page === selected}>
        {children.length > 0 ? <button className="fold" aria-expanded={!folded}
          aria-label={(folded ? "Expand " : "Collapse ") + page.title}
          onClick={() => setCollapsed(folded ? collapsed.filter(k => k !== key) : [...collapsed, key])}>
          {folded ? "▸" : "▾"}</button> : <span className="fold" />}
        <button aria-current={page === selected || undefined} onClick={() => hub.open(key)}>
          {page.title}<small>{!level ? "main field" : children.length || ""}</small>
        </button>
      </div>
      {!folded && children.map(child => draw(child, level + 1))}
    </div>;
  }
  return <div className="tree">{pages.filter(p => !pages.some(parent =>
    p.address.startsWith(parent.address + "/") && p.address.split("/").length === parent.address.split("/").length + 1
  )).map(root => draw(root, 0))}</div>;
}

type Edit = "add" | "rename" | "edit" | "remove";

function MapEditor({ hub, page, action, close }: { hub: Hub; page: Page; action: Edit; close: () => void }) {
  const initial = action === "rename" ? page.title : "";
  const [text, setText] = useState(initial);
  // Keep inline links exactly where a hand-written Markdown page placed them.
  const [parts, setParts] = useState(() => page.text.split(/(\[\[map:[^\]\r\n]+\]\])/gu));
  const [links, setLinks] = useState(page.headerLinks);
  const linksChanged = links.join("\n") !== page.headerLinks.join("\n");
  const [parent, setParent] = useState(page.address.split("/").length < 4 ? page.address : page.address.slice(0, page.address.lastIndexOf("/")));
  const editable = action === "edit";
  const remove = action === "remove";
  function chip(key: string, unlink: () => void) {
    return <button className="unlink" type="button" onClick={unlink} title="Remove link">
      {hub.title(key)} <span aria-hidden="true">×</span>
    </button>;
  }
  const titles = { edit: "Edit " + page.title, rename: "Rename " + page.title, remove: "Remove " + page.title + "?", add: "Add to memory" };
  return <Editor title={titles[action]} close={close} submit={remove ? "Remove" : action === "add" ? "Add page" : "Save"}
    dirty={editable ? parts.join("") !== page.text || linksChanged : text !== initial}
    disabled={!editable && !remove && !text.trim()} danger={remove} save={async () => {
      const { address, modified } = page;
      if (editable) await window.alrai.edit(address, modified, parts.join(""), linksChanged ? links : undefined);
      if (action === "rename") await window.alrai.rename(address, modified, text);
      if (action === "add") hub.open(await window.alrai.add(parent, text));
      if (remove) {
        await window.alrai.remove(address, modified);
        hub.memory("map", address.includes("/") ? address.slice(0, address.lastIndexOf("/")) : "");
      }
      await hub.refresh();
      if (editable) hub.setNotice("Saved to " + hub.title(page.address));
    }}>
    {action === "add" && <label>Under
      <select value={parent} onChange={event => setParent(event.target.value)}>
        <option value="">New main field</option>
        {hub.data.pages.filter(p => p.address.split("/").length < 4).map(p =>
          <option value={p.address} key={p.address}>{hub.title(p.address)}</option>)}
      </select>
    </label>}
    {editable ? <>
      <div className="pageText">Page text
        <div className="parts">{parts.map((part, i) => <div key={i}>
          {i % 2 === 0 ? <textarea aria-label="Page text" rows={parts.length === 1 ? 9 : 1}
            value={part} onChange={event => setParts(parts.map((value, j) => i === j ? event.target.value : value))} />
            : chip(part.slice(2, -2), () => setParts([
                ...parts.slice(0, i - 1), parts[i - 1] + parts[i + 1], ...parts.slice(i + 2),
              ]))}
        </div>)}</div>
      </div>
      {links.length > 0 && <div className="attached">{links.map((key, index) =>
        <span key={index}>{chip(key, () => setLinks(links.filter((_, i) => i !== index)))}</span>)}</div>}
      <label>Link another page
        <select value="" onChange={event => setLinks([...links, event.target.value])}>
          <option disabled value="">Choose a page…</option>
          {hub.data.pages.filter(p => p.address !== page.address && !links.includes(p.address)
            && !parts.includes("[[" + p.address + "]]")).map(p =>
            <option value={p.address} key={p.address}>{hub.title(p.address)}</option>)}
        </select>
      </label>
    </> : remove ? <p>This deletes the Markdown page and its contents. Your chats and Alrai’s facts stay.</p>
      : <label>Page name<input value={text} maxLength={64} onChange={event => setText(event.target.value)} /></label>}
    {action === "rename" && <p className="note">The file keeps its original name so existing links still work.</p>}
  </Editor>;
}

function MapPage({ hub, page, edit }: { hub: Hub; page: Page; edit: (action: Edit) => void }) {
  const items = hub.data.suggestions.filter(s => s.about === page.address);
  const canRemove = !hub.data.pages.some(p => p.address.startsWith(page.address + "/"));
  const atLimit = page.address.split("/").length === 4;
  const notes = page.text.replace(/\[\[(map:[^\]]+)\]\]/g, (_, key) => hub.title(key));
  return <div className="mapBody">
    <nav className="mapSide" aria-label="Map">
      <Tree hub={hub} selected={page} />
      {atLimit ? <p className="note">Three levels deep. Choose a parent to add another branch.</p>
        : <button className="subtle" onClick={() => edit("add")}>+ Add a branch</button>}
    </nav>
    <section className="mapPage" key={page.address}>
      <p className="crumbs">{hub.path(page.address).join(" / ")}</p>
      <div className="pageHead"><h2>{page.title}</h2>
        <div className="links">
          <button onClick={() => edit("edit")}>Edit page</button>
          <button onClick={() => edit("rename")}>Rename</button>
          <button disabled={!canRemove} title={canRemove ? "Remove this page" : "Remove the branches inside this page first"}
            onClick={() => edit("remove")}>Remove</button>
        </div>
      </div>
      <p className="hint">Last edited {hub.date(page.modified)}</p>
      <h3 className="caption">What Alrai should know</h3>
      {notes.trim() ? <Markdown text={notes} />
        : <button className="subtle" onClick={() => edit("edit")}>+ Write your first note</button>}
      <h3 className="caption">Linked</h3>
      {!page.related.length && <p className="hint">Links to and from this page will appear here.</p>}
      <div className="links">{page.related.map(({ address, missing }) =>
        <button key={address} disabled={missing} onClick={() => hub.open(address)}>
          {missing ? "Missing · " : address.startsWith("chat:") ? "Chat · " : address.startsWith("memory:") ? "Memory · " : ""}
          {hub.title(address)}</button>)}</div>
    </section>
    <aside className="mapRight">
      <h3>Suggestions for {page.title} {items.length > 0 && <span className="count">{items.length}</span>}</h3>
      {items.map(item => <Review key={item.id} item={item} hub={hub} editPage={() => edit("edit")} />)}
      {!items.length && <p className="hint">Nothing waiting for this page.</p>}
      <p className="note">Alrai only suggests. Nothing here changes until you say yes. You can edit or remove any line yourself.</p>
    </aside>
  </div>;
}

export function Approvals({ hub }: { hub: Hub }) {
  const { plugins, pending, suggestions } = hub.data;
  return <section className="card memory">
    <header className="memoryHead"><h1>Needs your OK</h1></header>
    <div className="scroll"><section className="reviews">
      {plugins.map(({ id, name }) => {
        const requests = pending.filter(request => request.plugin === id);
        return requests.length > 0 && <div key={id}>
          <h2>{name}</h2>
          {requests.map(request => <PluginReview key={request.item.id} request={request} hub={hub} />)}
        </div>;
      })}
      {suggestions.length > 0 && <>
        <div className="reviewHead"><h2>Your Map</h2><AddAll hub={hub} /></div>
        <p className="hint">Dismiss skips this edit. If you dismiss every card for a detail, Alrai rejects it and keeps any earlier version. Your chat stays unchanged.</p>
        {suggestions.map(item => <Review key={item.id} item={item} hub={hub} detail />)}
      </>}
      {!pending.length && !suggestions.length && <div className="empty">No changes waiting for your OK.</div>}
    </section></div>
  </section>;
}

export function Memory({ hub }: { hub: Hub }) {
  const { tab, data } = hub;
  const [editor, setEditor] = useState<{ page: Page; action: Edit }>();
  const page = data.pages.find(p => p.address === hub.selected) ?? data.pages.find(p => !p.address.includes("/")) ?? data.pages[0];
  const edit = (action: Edit) => setEditor({ action, page });
  return <section className="card memory">
    <header className="memoryHead">
      <h1>Memory</h1>
      <div className="tabs">
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map(key =>
          <button key={key} aria-pressed={tab === key} onClick={() => hub.memory(key)}>
            {tabs[key]}
          </button>)}
        <button onClick={() => hub.navigate("approvals")}>Needs your OK {data.suggestions.length + data.pending.length}</button>
      </div>
      {tab === "map" && page && <button className="btn primary" onClick={() => edit("add")}>+ Add to memory</button>}
    </header>
    {tab === "map" && (page ? <MapPage hub={hub} page={page} edit={edit} /> : <Setup hub={hub} />)}
    {tab === "facts" && <Facts hub={hub} key={hub.focus} />}
    {editor && <MapEditor {...editor} hub={hub} close={() => setEditor(undefined)} />}
  </section>;
}
