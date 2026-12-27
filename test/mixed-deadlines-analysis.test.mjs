import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyse, check } from "../experiments/mixed-deadlines/analysis.mjs";

const report = JSON.parse(await readFile(new URL("../experiments/mixed-deadlines/report.json", import.meta.url)));

test("reproduce the mixed deadline decision and both bootstrap contrasts from 120 journals", () => {
  const result = analyse(report.rows);
  assert.deepEqual(result, report);
  assert.deepEqual(result.scores.map(({ all }) => [all.correct, all.expired, all.falseAccepts]),
    [[1955, 0, 95], [1854, 321, 67], [2049, 0, 89]]);
  assert.deepEqual(result.scores[2].two, result.scores[0].two);
  assert.equal(result.decision.retain, true);
});

test("reject altered timing, unpaired inputs, duplicate evidence and undercounted costs", () => {
  for (const corrupt of [
    (rows) => { rows[2].deadline.reverse(); },
    (rows) => { rows[2].tasksHash = rows[3].tasksHash; },
    (rows) => { rows[2].runId = rows[0].runId; },
    (rows) => { rows[1].predictions = rows[1].predictions.replace("x", "-"); },
    (rows) => { rows[1].credits--; },
  ]) {
    const rows = structuredClone(report.rows);
    corrupt(rows);
    assert.throws(() => check(rows), assert.AssertionError);
  }
});
