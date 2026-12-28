import { parentPort, workerData } from "node:worker_threads";
import { bundled } from "./bundled.ts";

// Plugin engines can do synchronous file and SQLite work. Keep it off the
// desktop thread and skip ticks while the previous batch is still running.
const plugins = bundled(workerData.home);
let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    for (const { id, command } of plugins.schedules) {
      try {
        const result = await plugins.bind(id)(command);
        if (result && typeof result === "object" && "notice" in result &&
            typeof result.notice === "string" && result.notice.trim()) {
          parentPort!.postMessage(result.notice);
        }
      } catch {
        console.warn("Couldn’t run the schedule for " + id + ". Will retry.");
      }
    }
  } finally { running = false; }
}

setInterval(tick, 60_000);
void tick();
