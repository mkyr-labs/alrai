// Launched by desktop.test.ts with an isolated home, profile and fake provider.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow } from "electron";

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

  async function exercise() {
    await wait("document.querySelector('.overview') !== null");
    assert.equal(await evaluate("typeof require + typeof process + typeof ipcRenderer"), "undefined".repeat(3));
    assert.deepEqual(await evaluate("Object.keys(window.alrai).sort()"),
      "accept add chat configure dismiss dismissReminder edit forget openInstall overview plan providerStatus remove rename search setup stop".split(" "));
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
    app.quit();
  }
  view.once("did-finish-load", () => { void exercise().catch(fail); });
});
void import(pathToFileURL(resolve("out/main.js")).href).catch(fail);
