import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { analyse } from "../experiments/neighbor-query/analysis.mjs";

const report = JSON.parse(await readFile(new URL("../experiments/neighbor-query/report.json", import.meta.url)));

test("the frozen ANU classification strings reproduce all paired decisions and intervals", () => {
  assert.deepEqual(analyse(report.rows), report);
  const { independent, targeted, random } = report.primary.arms;
  assert.equal(independent.correct, 995);
  assert.equal(targeted.correct, random.correct);
  assert.equal(targeted.correct, independent.correct + targeted.repairs - targeted.harms);
  assert.equal(report.decision.recommendTargeting, false);
});

test("the ANU readout rejects missing runs, unpaired traffic and decisions without evidence", () => {
  assert.throws(() => analyse(report.rows.slice(1)), /Expected 120/);
  for (const field of ["tasksHash", "choices", "predictions"]) {
    const rows = structuredClone(report.rows);
    const row = rows[1];
    if (field === "tasksHash") row.tasksHash = rows[4].tasksHash;
    if (field === "choices") {
      const index = row.choices.indexOf("-");
      const other = row.choices.search(/[012]/);
      const chars = [...row.choices];
      [chars[index], chars[other]] = [chars[other], chars[index]];
      row.choices = chars.join("");
    }
    if (field === "predictions") {
      const i = row.choices.indexOf("-");
      const changed = row.predictions[i] === "0" ? "1" : "0";
      row.predictions = row.predictions.slice(0, i) + changed + row.predictions.slice(i + 1);
    }
    assert.throws(() => analyse(rows));
  }
});
