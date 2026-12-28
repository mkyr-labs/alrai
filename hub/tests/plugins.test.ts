import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { pluginPath, webLink } from "../electron/links.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chat } from "@alrai/assistant";
import { run } from "../../cli/run.ts";
import { readPlugin } from "@alrai/kit";
import { Memory } from "@alrai/memory";
import { discover } from "@alrai/assistant/plugins";
import planner from "../../plugins/planner/plugin.json" with { type: "json" };
import money from "../../plugins/money/plugin.json" with { type: "json" };
import echo from "./fixtures/echo/plugin.json" with { type: "json" };

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "alrai-host-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const loaded: string[] = [];
  const host = discover(home, { "planner/plugin.json": planner, "echo/plugin.json": echo }, {
    "planner/index.ts": () => { loaded.push("planner"); return import("../../plugins/planner/index.ts"); },
    "echo/index.ts": () => { loaded.push("echo"); return import("./fixtures/echo/index.ts"); },
  });
  return { home, host, loaded };
}

test("screen links stay on the web and files stay inside the plugin folder", t => {
  const { home } = setup(t);
  const folder = join(home, "echo");
  mkdirSync(folder);
  mkdirSync(join(home, "other"));
  writeFileSync(join(folder, "note.md"), "Hello");
  symlinkSync(join(home, "other"), join(folder, "linked"), "junction");
  assert.equal(pluginPath(home, "echo", "note.md").directory, false);
  for (const path of ["../other", join(home, "other"), "linked"]) {
    assert.throws(() => pluginPath(home, "echo", path), /inside/);
  }
  assert.equal(webLink("https://example.org/"), "https://example.org/");
  for (const url of ["file:///outside", "javascript:alert(1)", "custom://launch"]) {
    assert.throws(() => webLink(url), /web link/);
  }
});

test("a bundled fixture appears and runs without starting other engines", async t => {
  const { host, loaded } = setup(t);
  const added = host.list.find(plugin => plugin.screen === echo.screen)!;
  assert.equal(added.version, echo.version);
  assert.deepEqual(loaded, []);
  assert.equal(await host.bind(added.id)("say", { word: "Hello" }), "Hello");
  assert.deepEqual(loaded, ["echo"]);
});

const paid = "Nike paid me 500 today";
const sponsor = "Nike is my sponsor for the reels";
const receipt = { kind: "income", action: "new", about: "map:business/finance/income",
  quote: paid, text: "Nike paid me 500", amount: "500", person: "Nike", when: "today" };

test("desktop and CLI chat each propose one payment, keeping the sponsor in memory", async t => {
  const prior = process.env.ALRAI_HOME;
  t.after(() => { if (prior === undefined) delete process.env.ALRAI_HOME; else process.env.ALRAI_HOME = prior; });
  for (const client of ["desktop", "cli"]) {
    const { home } = setup(t);
    process.env.ALRAI_HOME = home;
    await run(["map", "set", "business/finance", "Currency: EUR"]);
    const host = discover(home, { "money/plugin.json": money }, {
      "money/index.ts": () => import("../../plugins/money/index.ts"),
    });
    const message = sponsor + ". " + paid;
    const provider = {
      async complete(task: string) {
        return task === "chat" ? '[PLUGIN]{"plugin":"money","command":"add","args":{"direction":"in","amount":"500","party":"Nike"}}' :
          JSON.stringify({ type: "statement", operation: "remember", facts: [receipt, {
            quote: sponsor, text: sponsor, person: "Nike", kind: "person", key: "sponsor",
            action: "keep", about: "map:business/clients/nike",
          }] });
      },
    };
    const memory = new Memory(home);
    try {
      const turn = client === "desktop" ? await chat(memory, message, "test", provider, { tools: host.tools }) :
        JSON.parse(await run(["chat", message, "--session", "test", "--json"], provider));
      memory.refresh();
      const requests = await host.pending();
      assert.equal(requests.length, 1);
      assert.equal(requests[0].item.turn, turn.id);
      assert.match(requests[0].item.summary, /500.00 EUR.*Nike/);
      assert.deepEqual(memory.suggestions(), []);
      assert.deepEqual(memory.facts().map(f => f.text), [sponsor]);
      assert.deepEqual(await host.bind("money")("list"), []);
      await run(["money", "approve", requests[0].item.id]);
      assert.equal(JSON.parse(await run(["money", "list", "--json"])).length, 1);
    } finally { memory.close(); }
  }
});

test("without Money, a payment still goes to memory for approval", async t => {
  const { home, host } = setup(t);
  const memory = new Memory(home);
  try {
    await chat(memory, paid, "test", {
      async complete(task) {
        return task === "chat" ? "OK." : JSON.stringify({ type: "statement", operation: "remember", facts: [receipt] });
      },
    }, { tools: host.tools });
    assert.deepEqual(await host.pending(), []);
    assert.deepEqual(memory.facts().map(f => f.kind), ["payment"]);
    assert.equal(memory.suggestions().length, 1);
    assert.match(memory.suggestions()[0].afterText, /Nike.*500/);
  } finally { memory.close(); }
});

test("a Money total survives the memory income lookup in both the preview and saved reply", async t => {
  const { home } = setup(t);
  const host = discover(home, { "money/plugin.json": money }, {
    "money/index.ts": () => import("../../plugins/money/index.ts"),
  });
  const memory = new Memory(home);
  const question = "How much did I earn in December 2026?";
  const answer = "You received €1,200.00 in December.";
  const previews: string[] = [];
  try {
    await host.bind("money")("add", { direction: "in", amount: "1200.00", currency: "EUR", day: "2026-12-03", party: "Aster" });
    const turn = await chat(memory, question, "demo", {
      async complete(task, prompt) {
        if (task === "memory") return JSON.stringify({ type: "question", operation: "income", request: question, facts: [] });
        const { results } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
        if (!results.length) return '[PLUGIN]{"plugin":"money","command":"totals","args":{"month":"2026-12"}}';
        assert.match(results[0].result, /1200/);
        return answer;
      },
    }, { tools: host.tools, onReply: text => previews.push(text) });
    assert.deepEqual(previews, [answer]);
    assert.equal(turn.answer, answer);
    assert.equal(memory.recent("demo").at(-1)?.answer, answer);
  } finally { memory.close(); }
});

test("chat and each connector refuse permanent deletion even by command name", async t => {
  const { home } = setup(t);
  for (const plugin of ["notes", "content", "deals", "money"]) {
    const dir = new URL("../../plugins/" + plugin + "/", import.meta.url);
    const { default: manifest } = await import(new URL("plugin.json", dir).href, { with: { type: "json" } });
    const host = discover(home, { [plugin + "/plugin.json"]: manifest }, {
      [plugin + "/index.ts"]: () => import(new URL("index.ts", dir).href),
    });
    assert(!host.tools.catalog.some(tool => tool.command === "purge"));
    await assert.rejects(host.tools.call(plugin, "purge", { id: "x" }, "", ""), /only you.*Trash/i);
    const client = new Client({ name: "test", version: "1" });
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [fileURLToPath(new URL("connector/index.ts", dir))], env: { ALRAI_HOME: home },
      }));
      assert(!(await client.listTools()).tools.some(tool => tool.name === "purge"));
      const result = await client.callTool({ name: "purge", arguments: { id: "x" } });
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.content), /command and its fields/);
    } finally { await client.close(); }
  }
});

test("a bound screen cannot switch plugins, inject commands or skip the declared schema", async t => {
  const { home, host, loaded } = setup(t);
  const run = host.bind("echo");
  for (const command of ["planner.add", "add", "missing", "constructor", "__proto__"]) {
    await assert.rejects(run(command), /Unknown/);
  }
  for (const args of [{}, { word: "" }, { word: 42 }, { word: "ok", command: "add" }, { word: "ok", plugin: "planner" }]) {
    await assert.rejects(run("say", args), /fields/);
  }
  const plan = host.bind("planner");
  for (const args of [{ day: "2026-02-29" }, { minutes: 0 }, { kind: "memo" }, { reminder: 0.5 }]) {
    await assert.rejects(plan("add", { title: "Test", kind: "todo", ...args }), /fields/);
  }
  await assert.rejects(host.tools.call("planner", "add", { command: "approve" }, "", ""), /fields/);
  await assert.rejects(host.tools.call("planner", "approve", { id: "x" }, "", ""), /chat/);
  assert.deepEqual(loaded, []);

  // A plugin engine can request a declared read. The bundled caller's real
  // permissions still apply if it passes kit a different list of reads.
  const reader = { ...echo, id: "reader", screen: undefined, reads: ["echo.say", "planner.add"] };
  const scoped = discover(home, { "reader/plugin.json": reader, "echo/plugin.json": echo, "planner/plugin.json": planner }, {
    "reader/index.ts": async () => ({ reader: (_: string, { word }: { word: string }) =>
      readPlugin(home, { reads: [word] }, word, word === "echo.say" ? { word: "Hello" } : {}) }),
    "echo/index.ts": () => import("./fixtures/echo/index.ts"),
    "planner/index.ts": () => { throw new Error("A forbidden target was loaded."); },
  }).bind("reader");
  assert.equal(await scoped("say", { word: "echo.say" }), "Hello");
  assert.equal(await scoped("say", { word: "planner.add" }), undefined);
  await assert.rejects(scoped("say", { word: "planner.list" }), /cannot read/);
});

test("chat proposes through the connector queue, Cancel leaves data alone and approval applies once", async t => {
  const { home, host } = setup(t);
  const memory = new Memory(home);
  const run = host.bind("planner");
  const args = { title: "Post the trailer", kind: "todo" };
  const propose = async () => {
    const turn = await chat(memory, "Add a to-do to post the trailer", "demo", {
      async complete(task) {
        return task === "memory" ? '{"type":"request","facts":[]}' :
          "[PLUGIN]" + JSON.stringify({ plugin: "planner", command: "add", args });
      },
    }, { tools: host.tools });
    const [request] = await host.pending();
    assert.equal(request.item.turn, turn.id);
    assert.deepEqual(await run("search", { query: "trailer" }), []);
    return { id: request.item.id };
  };
  try {
    let calls = 0;
    await chat(memory, "Find the trailer and edit its title", "demo", {
      async complete(task) {
        return task === "memory" ? '{"type":"request","facts":[]}' :
          '[PLUGIN]{"plugin":"planner","command":"search","args":{"query":"trailer"}}';
      },
    }, { tools: { catalog: host.tools.catalog, async call() {
      calls++;
      return { result: { version: 1, text: "a".repeat(16000) } };
    } } });
    assert.equal(calls, 1, "an oversized record cannot feed a follow-up command");
    await run("cancel", await propose());
    assert.deepEqual(await host.pending(), []);
    const request = await propose();
    await run("approve", request);
    assert.deepEqual(await host.pending(), []);
    await assert.rejects(run("approve", request));
    assert.deepEqual((await run("search", { query: "trailer" }) as { title: string }[]).map(t => t.title), [args.title]);
  } finally { memory.close(); }
});
