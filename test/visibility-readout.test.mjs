import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyse } from "../experiments/genesis-1/visibility-analysis.mjs";
import { costChart } from "../experiments/genesis-1/visibility-chart.mjs";

const file = (name) => readFile(new URL("../experiments/genesis-1/" + name, import.meta.url), "utf8");

test("recompute the visibility decision and both cost curves from all 180 seed records", async () => {
  const report = JSON.parse(await file("visibility-report.json"));
  assert.deepEqual(analyse(report.rows), report);
  assert.equal(report.rows.length, 180);
  assert.equal(await file("visibility-cost.svg"), costChart(report) + "\n");
  const pilot = JSON.parse(await file("paired-report.json"));
  const earlier = new Set(pilot.rows.map((r) => r.exposure.tasksHash));
  assert.ok(report.rows.every((r) => !earlier.has(r.exposure.tasksHash)));
  const broken = structuredClone(report.rows);
  broken[0].exposure.tasksHash = "f".repeat(64);
  assert.throws(() => analyse(broken), /Mismatched/);
  assert.throws(() => analyse(report.rows.toReversed()));
  assert.throws(() => analyse(report.rows.slice(0, -1)), /Incomplete/);
});
