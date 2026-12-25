import { test } from "node:test";
import assert from "node:assert/strict";
import { groups } from "./agent_label.mjs";

test("an unsure photo counts nowhere", () => {
  const labels = { a: { state: "finished" }, b: { state: "progress" }, c: { state: "unsure" }, d: { state: "render" } };
  assert.deepEqual(groups(labels), { finished: ["a"], progress: ["b"], render: ["d"] });
});
