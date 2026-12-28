import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { chat } from "@alrai/assistant";
import { Memory } from "@alrai/memory";
import { discover } from "../electron/plugins.ts";
import planner from "../../plugins/planner/plugin.json" with { type: "json" };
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

test("a bundled fixture appears and runs without starting other engines", async t => {
  const { host, loaded } = setup(t);
  const added = host.list.find(plugin => plugin.screen === echo.screen)!;
  assert.equal(added.version, echo.version);
  assert.deepEqual(loaded, []);
  assert.equal(await host.bind(added.id)("say", { word: "Hello" }), "Hello");
  assert.deepEqual(loaded, ["echo"]);
});

test("a bound screen cannot switch plugins, inject commands or skip the declared schema", async t => {
  const { host, loaded } = setup(t);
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
    await run("cancel", await propose());
    assert.deepEqual(await host.pending(), []);
    const request = await propose();
    await run("approve", request);
    assert.deepEqual(await host.pending(), []);
    await assert.rejects(run("approve", request));
    assert.deepEqual((await run("search", { query: "trailer" }) as { title: string }[]).map(t => t.title), [args.title]);
  } finally { memory.close(); }
});
