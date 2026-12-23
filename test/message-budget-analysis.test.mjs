import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { analyse, check } from "../experiments/message-budget/analysis.mjs";

const report = JSON.parse(await readFile(new URL("../experiments/message-budget/report.json", import.meta.url)));
const original = JSON.parse(await readFile(new URL("../experiments/neighbor-query/report.json", import.meta.url)));

test("the capped panel reproduces the original runs, paired tallies and timed controls", () => {
  assert.deepEqual(analyse(report.rows), report);
  assert.deepEqual(report.rows.filter((row) => !row.deadline), original.rows.filter((row) => row.library >= 30));
  const score = (arm, deadline) => report.scores.find((r) => r.arm === arm && r.deadline === deadline);
  const { independent, targeted } = original.primary.arms;
  assert.equal(score(0, 3).correct, independent.correct);
  assert.equal(score(160, 3).correct, targeted.correct);
  assert.equal(score(160, 2).correct, targeted.correctByAgeTwo);
  assert.equal(score(160, 2).expired, targeted.messages / 2);
  assert.equal(score("deadline", 2).correct, independent.correct);
  assert.equal(score("deadline", 2).sends, 0);
  for (const row of report.scores) {
    assert.equal(row.submitted + row.expired, report.tasksPerArm);
    assert.equal(row.correct + row.incorrect, row.submitted);
    assert.equal(row.correct, independent.correct + row.repairs - row.harms);
  }
});

test("reject shifted exposure, off-budget decisions, log reuse and expiration counted as rejection", () => {
  for (const corrupt of [
    (r) => { r[5].tasksHash = r[10].tasksHash; },
    (r) => { r[7].choices = r[7].choices.replace(/[012]/, (v) => v === "1" ? "0" : "1"); },
    (r) => { r[12].runId = r[6].runId; },
    (r) => { r[10].predictions = r[10].predictions.replace("x", "-"); },
    (r) => { r[3].credits++; },
    (r) => { r.pop(); },
  ]) {
    const rows = structuredClone(report.rows);
    corrupt(rows);
    assert.throws(() => check(rows));
  }
});
