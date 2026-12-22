import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { analyse } from "../experiments/flight-fork/analysis.mjs";

const report = JSON.parse(await readFile(new URL("../experiments/flight-fork/report.json", import.meta.url)));
test("every reported flight decision and paired comparison follows from the same scene and branch records", () => {
  assert.deepEqual(analyse(report), report);
  assert.equal(report.two.arms.request.expired, 419);
  assert.equal(report.three.arms.request.expired, 0);
  assert.equal(report.changedScenes, 62);
  for (const { arms } of [report.two, report.three]) {
    assert.equal(arms.adaptive.correct, arms.exhaustive.correct);
    assert.equal(arms.adaptive.spoiled, 0);
    assert.ok(arms.adaptive.repaired > 0);
  }
});

test("a reused run, shifted scene, free send, missing branch or late submission invalidates the panel", () => {
  for (const change of [
    (w) => { w.runs[1].runId = w.runs[0].runId; },
    (w) => { w.scenes[0][1]++; },
    (w) => { w.runs[3].messages--; },
    (w) => { w.runs[1].tested = "1" + w.runs[1].tested.slice(1); },
    (w) => { w.runs[2].ages = w.runs[2].ages.replace("x", "3"); },
  ]) {
    const copy = structuredClone(report);
    change(copy.worlds[0]);
    assert.throws(() => analyse(copy));
  }
});
