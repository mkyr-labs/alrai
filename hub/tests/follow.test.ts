import assert from "node:assert/strict";
import { test } from "node:test";
import { follow } from "../src/follow.ts";

test("chat scrolls on send and leaves the reader in place while streaming", () => {
  for (const [label, top, before, after, expected] of [
    ["slow one for Dena", 245, 1, 1, false],
    ["Schreib weiter für Max", 119, 1, 1, false],
    ["send while scrolled up", 0, 0, 1, true],
  ] as const) {
    assert.equal(follow({ session: "work", jobs: before, bottom: 1709 }, "work", after, top), expected, label);
  }
});
