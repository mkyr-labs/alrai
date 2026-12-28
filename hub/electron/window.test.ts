// Launched by desktop.test.ts with an isolated home, profile and fake provider.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, safeStorage } from "electron";

assert(process.env.ALRAI_HOME && process.env.ALRAI_PROVIDER === "local");
BrowserWindow.prototype.show = () => {};
const fail = (error: unknown) => { console.error(error); app.exit(1); };
setTimeout(() => fail("Desktop test timed out"), 30_000).unref();
app.once("browser-window-created", (_, win) => {
  const view = win.webContents;
  const evaluate = (code: string) => view.executeJavaScript(code);
  async function wait(test: string) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(test)) return;
      await delay(30);
    }
    throw new Error("Missing " + test);
  }
  async function click(selector: string) {
    const button = "document.querySelector(" + JSON.stringify(selector) + ")";
    await wait(button + " && !" + button + ".disabled");
    await evaluate(button + ".click()");
  }
  async function send(text: string, count?: number) {
    await evaluate(`{
      const input = [...document.querySelectorAll("textarea")].find(el => el.offsetWidth);
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }`);
    await click(".workspace.closed .quick .primary,.workspace:not(.closed) .assistant .entry .primary");
    if (count) await wait("document.querySelectorAll('.reply').length === " + count);
  }

  async function checkKeyPrivacy() {
    const key = process.env.ALRAI_TEST_MARKER!;
    assert(key);
    const home = resolve(process.env.ALRAI_HOME!, "hub");
    const file = resolve(home, "keys/openai.enc");
    const original = globalThis.fetch;
    let sent = false;
    globalThis.fetch = async (url, init) => {
      assert(init?.redirect === "error" && new Headers(init.headers).get("authorization") === "Bearer " + key);
      if (url === "https://api.openai.com/v1/models") return Response.json({});
      assert(url === "https://api.openai.com/v1/chat/completions");
      sent = true;
      return new Response(key, { status: 401 });
    };
    try {
      await evaluate("alrai.overview('test').then(o => { window.config = { ...o.settings, provider: 'openai' }; })");
      const reply = await evaluate(`alrai.configure(config, ${JSON.stringify(key)}).then(() => 'saved', e => e.message)`);
      assert(!reply.includes(key));
      if (!await safeStorage.isAsyncEncryptionAvailable() ||
          (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) {
        assert(reply !== "saved" && !existsSync(file));
        return;
      }
      assert(reply === "saved");
      assert(!readFileSync(resolve(home, "providers.json"), "utf8").includes(key));
      const data = Buffer.from(readFileSync(file, "utf8"), "base64");
      assert(!data.includes(key) && (await safeStorage.decryptStringAsync(data)).result.includes(key));
      copyFileSync(file, resolve(home, "keys/anthropic.enc"));
      const swapped = await evaluate("alrai.providerStatus({...config, provider:'anthropic'}).catch(e => e.message)");
      assert(swapped !== "Ready" && !swapped.includes(key));
      const update = await evaluate(`new Promise(resolve => {
        window.addEventListener('alrai-chat-update', event => { if (event.detail.finished) resolve(event.detail); });
        alrai.chat('test', 'hello');
      })`);
      assert(sent && update.error.includes("Key rejected"));
      assert(!JSON.stringify([update, await evaluate("alrai.overview('test')")]).includes(key));
      assert(await evaluate("alrai.providerStatus(config)") === "Key rejected");

      // Simulate an encrypted grant and an upstream error that echoes a secret.
      const name = ".auth/desktop-chatgpt";
      const token = { access: key, refresh: key + "-refresh", expires: Date.now() + 60_000,
        type: "oauth", choices: [{ id: "one", label: "One" }] };
      mkdirSync(resolve(home, "../.auth"), { recursive: true });
      const grant = await safeStorage.encryptStringAsync(JSON.stringify({ name, value: token }));
      writeFileSync(resolve(home, "..", name), grant.toString("base64"));
      let requested = false;
      globalThis.fetch = async (url, init) => {
        assert(url === "https://api.openai.com/v1/responses");
        assert(new Headers(init?.headers).get("authorization") === "Bearer " + key);
        requested = true;
        return Response.json({ error: { code: "subscription_sharing_usage_limit_exceeded", message: key } }, { status: 429 });
      };
      const replies = await evaluate(`(async () => {
        await alrai.configure({ ...config, provider: 'chatgpt' });
        const updates = [];
        await new Promise(resolve => {
          window.addEventListener('alrai-chat-update', event => {
            updates.push(event.detail);
            if (event.detail.finished) resolve();
          });
          alrai.chat('test', 'hello');
        });
        return [updates, await alrai.planModels(), await alrai.overview('test'), document.body.innerText];
      })()`);
      assert(requested && JSON.stringify(replies).includes("ChatGPT plan's limit"));
      assert(!JSON.stringify(replies).includes(key));
      assert(!readFileSync(resolve(home, "providers.json"), "utf8").includes(key));
    } finally { globalThis.fetch = original; }
  }

  async function exercise() {
    await wait("document.querySelector('.overview') !== null");
    assert.equal(await evaluate("typeof require + typeof process + typeof ipcRenderer"), "undefined".repeat(3));
    assert.deepEqual(await evaluate("Object.keys(window.alrai).sort()"),
      "accept add chat configure copyLoginLink dismiss dismissReminder edit forget forgetKey login loginRedirect logout manageUsage openInstall overview planModels providerStatus remove rename search setup stop takePluginRunner".split(" "));
    assert(await evaluate("(() => { try { alrai.takePluginRunner(); return false } catch { return true } })()"));
    assert(await evaluate("alrai.openInstall('https://example.org').then(() => false, () => true)"));
    assert(await evaluate("fetch(location.href).then(() => false, () => true)"));
    assert(await evaluate("alrai.add('../outside','test').then(() => false, () => true)"));
    await click(".grid2 .primary");
    await click(".starters button:nth-child(3)");
    await click(".setup .primary");
    await wait("document.querySelectorAll('.branch').length === 4");
    await click(".rail [aria-label=Home]");
    await wait("document.querySelector('.shell').dataset.ready === 'true'");
    await send("My client Pit wants invoices on the 1st", 1);
    await click(".overview .approval .primary");
    await wait("!document.querySelector('.approval')");
    await click(".assistant [aria-label='Expand chat']");
    await send("Pit now wants them on the 15th", 2);
    await wait("document.querySelector('.progress')?.innerText.includes('Saving to memory')");
    await send("When does Pit want invoices?");
    await wait("document.querySelectorAll('.progress')[1]?.innerText.includes('Queued')");
    writeFileSync(resolve(process.env.ALRAI_HOME!, "../queued"), "ok");
    await wait("document.querySelectorAll('.reply').length === 3");
    await send("When does Pit want invoices?", 4);
    await wait("!document.querySelector('.progress')");
    assert.equal(await evaluate("document.querySelectorAll('.mismatch').length"), 1);
    await click(".rail [aria-label=Memory]");
    await click(".tabs button:nth-child(2)");
    await click(".forget");
    await click("dialog .danger");
    await wait("!document.querySelector('dialog,.forget')");
    await click(".rail [aria-label=Home]");
    await send("Nike paid me €500 today", 5);
    await wait("!document.querySelector('.progress') && document.querySelector('.plugin-summary')?.innerText.includes('Nike')");
    assert.equal(await evaluate("document.querySelectorAll('.overview .approval').length"), 1);
    await click(".overview .approval .primary");
    await wait("!document.querySelector('.approval')");
    await checkKeyPrivacy();
    app.quit();
  }
  view.once("did-finish-load", () => { void exercise().catch(fail); });
});
void import(pathToFileURL(resolve("out/main.js")).href).catch(fail);
