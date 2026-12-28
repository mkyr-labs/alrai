// Run separately from the headless checks. Both clients use the same local fake.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { transformWithEsbuild } from "vite";
import { run } from "../../cli/run.ts";

const dir = mkdtempSync(join(tmpdir(), "alrai-desktop-"));
const desktop = join(dir, "desktop");
let saving = false;
const server = createServer(async (req, res) => {
  if (req.url === "/health") { res.end('{"status":"ok"}'); return; }
  assert.equal(saving, false, "A new model call overtook the unfinished memory save");
  let body = "";
  for await (const chunk of req) body += chunk;
  const input = JSON.parse(body);
  const prompt = input.messages.at(-1).content;
  const { context, known, message, tools } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
  if (message === "Nike paid me €500 today") {
    if (!input.response_format) assert(tools.some((t: { plugin: string; command: string }) => t.plugin === "money" && t.command === "add"));
    const content = input.response_format ? JSON.stringify({
      type: "statement", operation: "remember", facts: [{
        quote: message, text: "Nike paid me €500", kind: "income", action: "new", about: "map:business/finance/income",
        person: "Nike", amount: "500", currency: "EUR", when: "today",
      }],
    }) : '[PLUGIN]{"plugin":"money","command":"add","args":{"direction":"in","amount":"500","currency":"EUR","party":"Nike"}}';
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    return;
  }
  // Only the extraction prompt assigns numbered IDs for replaces and usedFacts.
  const previous = input.response_format ? known[0] : context.facts[0];
  const day = message.match(/\d+(?:st|th)/)?.[0];
  const text = "Pit wants invoices on the " + day;
  if (input.response_format && day === "15th") {
    saving = true;
    for (let n = 0; n < 200 && !existsSync(join(dir, "queued")); n++) await delay(30);
    assert.ok(existsSync(join(dir, "queued")), "The reply was hidden until memory finished");
    saving = false;
  }
  const content = input.response_format ? JSON.stringify({
    type: !day ? "question" : previous ? "correction" : "statement",
    request: day ? "" : message, operation: day ? "remember" : "recall",
    subject: "Pit", scope: "party", period: "", usedFacts: !day && previous ? [previous.id] : [],
    facts: day ? [{
      about: "map:business/clients/pit", key: "invoice-day", kind: "detail", text,
      quote: message, person: "Pit", role: "", amount: "", currency: "",
      valid_from: "", valid_until: "", when: "", action: previous ? "change" : "add",
      replaces: previous?.id ?? "", oldLine: previous?.text ?? "",
    }] : [],
  }) : day ? "Got it." : previous?.text ?? "Unknown";
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  process.env.ALRAI_PROVIDER = "local";
  process.env.ALRAI_LOCAL_URL = "http://127.0.0.1:" + address.port;
  process.env.ALRAI_NOW = "2026-01-10";
  process.env.ALRAI_HOME = join(dir, "cli");

  const entry = join(dir, "window.mjs");
  const source = readFileSync(new URL("./window.test.ts", import.meta.url), "utf8");
  writeFileSync(entry, (await transformWithEsbuild(source, "window.test.ts")).code);
  const electron = createRequire(import.meta.url)("electron") as string;
  const marker = randomUUID();
  const child = spawn(electron, ["--disable-gpu", "--user-data-dir=" + join(dir, "profile"), entry], {
    env: { ...process.env, ALRAI_HOME: desktop, ALRAI_TEST_MARKER: marker }, windowsHide: true,
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log += chunk; });
  const [code] = await once(child, "close");
  assert(!log.includes(marker), "An API key reached desktop logs");
  if (log) process.stderr.write(log);
  assert.equal(code, 0);

  const cli = async (...args: string[]) => JSON.parse(await run([...args, "--json"]));
  const session = join(desktop, "chat", readdirSync(join(desktop, "chat"))[0]);
  const transcript = readFileSync(session, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(transcript.length, 5);
  // Both proposals were announced once. Only the correction is still pending in the window.
  assert.deepEqual(transcript.map(t => Boolean(t.notice)), [true, true, false, false, false]);
  for (const turn of transcript.slice(2, 4)) assert.equal(turn.answer, "Pit wants invoices on the 15th");
  for (const child of ["clients", "finance", "projects"]) await cli("map", "set", "business/" + child, "");
  for (const [i, turn] of transcript.entries()) {
    const reply = await cli("chat", turn.user);
    assert.equal(reply.answer, [turn.answer, turn.notice].filter(Boolean).join("\n"));
    if (!i) await cli("memory", "accept", (await cli("memory", "suggestions"))[0].id);
  }
  const payments = await cli("money", "pending");
  assert.equal(payments.length, 1);
  await cli("money", "approve", payments[0].id);
  const facts = await cli("memory", "show");
  assert.equal(facts[0].text, "Pit wants invoices on the 15th");
  assert.equal(facts[1].text, "Pit wants invoices on the 1st");
  assert.equal(facts[1].replacedBy, facts[0].id);
  await cli("memory", "forget", facts[0].id);
  const state = async () => ({
    pages: (await cli("map", "list")).map(({ address, text }: { address: string; text: string }) => [address, text]),
    facts: (await cli("memory", "show")).map(({ text, validUntil }: { text: string; validUntil: string }) => [text, validUntil]),
    pending: await cli("memory", "suggestions"),
    money: (await cli("money", "list")).map(({ id, ...entry }: { id: string }) => entry),
    requests: await cli("money", "pending"),
  });
  const expected = await state();
  assert.equal(expected.money.length, 1);
  assert.equal(expected.money[0].party, "Nike");
  assert.equal(expected.money[0].amount, "500.00");
  assert.deepEqual(expected.requests, []);
  process.env.ALRAI_HOME = desktop;
  assert.deepEqual(await state(), expected);
  console.log("Desktop and CLI agree after setup, chat, approval, correction, forget and a Money payment.");
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
