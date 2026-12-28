import { ProviderStatus } from "./SignIn";
import { displayDate, displayTime } from "@alrai/kit/day";
import { Entry, Recent } from "./Chat";
import { day, type Hub } from "./model";
import { Review } from "./Review";
import { PluginReview } from "./Plugins";

export function Home({ hub }: { hub: Hub }) {
  const { pages, facts, suggestions, chats, at, weekStart } = hub.data;
  const now = new Date(at);
  const greeting = now.getHours() < 12 ? "morning" : now.getHours() < 18 ? "afternoon" : "evening";
  const recent = facts.filter(f => !f.validUntil && day(f.created) >= weekStart && day(f.created) <= day(at));
  const { pending, calendar } = hub.data;
  const { todos } = hub.data.plan;
  const local = day(at);
  const overdue = todos.filter(t => t.day && t.day < local && !t.done);
  // Preserve the planner's time order within each group. Finished work comes last.
  const today = overdue.slice(0, 3);
  const finished = [];
  for (const item of hub.data.plan.today) {
    let past = item.done;
    if (item.kind === "event") {
      const end = new Date(item.day + "T" + item.time);
      end.setMinutes(end.getMinutes() + item.minutes);
      past = end <= now;
    }
    if (past) finished.push(item);
    else today.push(item);
  }
  today.push(...overdue.slice(3), ...finished);
  const count = suggestions.length + pending.length;
  const roots = pages.filter(p => !p.address.includes("/"));
  const topics = pages.map(p => p.address.split("/").at(-1));
  const prompts = topics.includes("markets") || topics.includes("strategies")
    ? ["Review my trading journal", "What did I learn this week?", "Compare my strategies"]
    : topics.includes("content") || topics.includes("partnerships")
    ? ["What did I promise?", "Catch me up on this week", "Ideas for Friday’s video"]
    : topics.includes("projects") || topics.includes("finance")
    ? ["Review my projects", "What did I promise clients?", "Catch me up on this week"]
    : ["What did I promise?", "Catch me up on this week", "What do you remember about me?"];
  return <section className="card overview">
    <div className="ovhead">
      <div>
        <h1>Good {greeting}</h1>
        <p>{displayDate(local, local)}
          {overdue.length > 0 && " · " + overdue.length + " overdue"}
          {count > 0 && " · " + count + (count === 1 ? " change needs" : " changes need") + " your OK"}</p>
      </div>
      {hub.display === "closed" && <div className="quick">
        <Entry hub={hub} quick />
        <ProviderStatus hub={hub} />
      </div>}
    </div>
    <div className="chips">
      {calendar && <button className="btn" onClick={() => hub.openPlan()}>Plan my day</button>}
      {prompts.map(prompt =>
        <button className="btn" key={prompt} onClick={() => hub.ask(prompt)}>{prompt}</button>)}
    </div>
    <div className="grid3">
      <section className="card box">
        <h2 className="caption">Needs your OK {count > 0 && <span className="count">{count}</span>}
          <button onClick={() => hub.navigate("approvals")}>See all</button></h2>
        {pending.slice(0, 2).map(request => <PluginReview key={request.plugin + request.item.id} request={request} hub={hub} />)}
        {suggestions.slice(0, Math.max(0, 2 - pending.length)).map(item => <Review key={item.id} item={item} hub={hub} />)}
        {!count && <p className="hint">No changes waiting. You’ll see suggestions for your Map and plan here.</p>}
      </section>
      <section className="card box">
        <h2 className="caption">Today{calendar && <button onClick={() => hub.openPlan()}>Open {calendar.name}</button>}</h2>
        {today.slice(0, 6).map(item => <button key={item.id} className="learn" onClick={() => hub.openPlan(item)}>
          {item.day < local ? <time className="home-overdue">Overdue</time> : <time>{displayTime(item.time) || "To-do"}</time>}
          <span>{item.done ? <s>{item.title}</s> : item.title}</span>
          {item.kind === "todo" && <small>{item.done ? "Done" : item.day < local ? displayDate(item.day, local) : item.time && "To-do"}</small>}
        </button>)}
        {!today.length && <p className="hint">{hub.data.planError || "Nothing planned for today."}</p>}
        {today.length > 6 && <button className="subtle" onClick={() => hub.openPlan()}>See all {today.length} items</button>}
      </section>
      <section className="card box">
        <h2 className="caption">Alrai learned this week<button onClick={() => hub.memory("facts")}>Alrai's memory</button></h2>
        {recent.slice(0, 4).map(f => <button className="learn" key={f.id} onClick={() => hub.open("memory:" + f.id)}>
          <span>{f.text}</span><small>{displayDate(day(f.created), local)}</small>
        </button>)}
        {!recent.length && <p className="hint">New details from your chats will appear here.</p>}
      </section>
    </div>
    <div className="grid2">
      <section className="card box">
        <h2 className="caption">Your Map<button onClick={() => hub.memory("map")}>Open memory</button></h2>
        {!pages.length && <>
          <p className="hint">Give your notes a home. Choose a starter Map or make your own.</p>
          <button className="btn primary" onClick={() => hub.memory("map")}>Set up your Map</button>
        </>}
        {roots.slice(0, 3).map(root => {
          const descendants = pages.filter(p => p.address.startsWith(root.address + "/"));
          return <div key={root.address} className="tree">
            <button onClick={() => hub.open(root.address)}><span>▾</span><b>{root.title}</b>
              <small>{descendants.length + 1} {descendants.length ? "pages" : "page"}</small></button>
            {descendants.filter(p => p.address.split("/").length === 2).slice(0, 4).map(child =>
              <button key={child.address} onClick={() => hub.open(child.address)}>
                <span>▸</span>{child.title}
                <small>{descendants.filter(p => p.address.startsWith(child.address + "/") && p.address.split("/").length === 3)
                  .map(p => p.title).join(" · ")}</small>
              </button>)}
          </div>;
        })}
      </section>
      <section className="card box">
        <h2 className="caption">Pick up where you left off<button onClick={() => hub.showChat()}>Open chat</button></h2>
        <Recent hub={hub} />
        {!chats.length && <p className="hint">Start a conversation and you can come back to it here.</p>}
      </section>
    </div>
  </section>;
}
