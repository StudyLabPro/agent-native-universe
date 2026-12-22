/** Recompute the paired estimates from verified per-task decisions. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { DeterministicRng } from "../../dist/lab/index.js";
import { panelHash } from "./panel.mjs";

const names = ["independent", "targeted", "random"];
const sum = (values) => values.reduce((a, b) => a + b, 0);
const resamples = 100_000;

function interval(differences) {
  const rng = new DeterministicRng("neighbor-query-v1-bootstrap");
  const samples = new Int32Array(resamples);
  for (let i = 0; i < resamples; i++) {
    for (let j = 0; j < 20; j++) samples[i] += differences[rng.nextInt(20)];
  }
  samples.sort();
  return {
    differences, meanPerLibrary: sum(differences) / 20,
    percentile95PerLibrary: [samples[2499] / 20, samples[97499] / 20],
  };
}

function score(row, baseline) {
  const counts = {
    correct: 0, correctKnown: 0, falseAccepts: 0, wrongKnown: 0, repairs: 0, harms: 0,
    correctByAgeTwo: 0, messages: row.messages, credits: row.credits, bytes: row.bytes,
  };
  for (const [i, truth] of [...row.labels].entries()) {
    const answer = row.predictions[i];
    const correct = answer === truth;
    const local = baseline.predictions[i] === truth;
    if (row.choices[i] === "-") {
      assert.equal(answer, baseline.predictions[i], "Local decision changed without a reply");
      if (correct) counts.correctByAgeTwo++;
    }
    if (correct) counts.correct++;
    if (correct && truth !== "-") counts.correctKnown++;
    if (!correct && truth === "-") counts.falseAccepts++;
    if (!correct && truth !== "-" && answer !== "-") counts.wrongKnown++;
    if (correct && !local) counts.repairs++;
    if (!correct && local) counts.harms++;
  }
  assert.equal(counts.correct, counts.correctKnown + 40 - counts.falseAccepts);
  return counts;
}

function validate(rows) {
  assert.equal(rows.length, 120, "Expected 120 query runs");
  assert.equal(new Set(rows.map((row) => row.runId)).size, 120);
  assert.equal(new Set(rows.map((row) => row.configHash)).size, 40);
  assert.equal(new Set(rows.map((row) => row.tasksHash)).size, 40);
  for (const [i, row] of rows.entries()) {
    const ref = rows[i - i % 3];
    assert.equal(row.library, 10 + Math.floor(i / 3));
    assert.equal(row.arm, names[i % 3]);
    assert.match(row.runId, /^run-[a-f0-9]{32}$/);
    assert.match(row.commitment, /^sha256:[a-f0-9]{64}$/);
    for (const hash of [row.finalEventHash, row.configHash, row.tasksHash]) assert.match(hash, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(row.events) && row.events > 0);
    assert.equal(row.tasksHash, ref.tasksHash);
    assert.equal(row.configHash, ref.configHash);
    assert.equal(row.labels, ref.labels);
    assert.match(row.labels, /^[-0-7]{80}$/);
    for (let label = 0; label < 8; label++) assert.equal(row.labels.split(String(label)).length, 6);
    assert.match(row.predictions, /^[-0-7]{80}$/);
    assert.match(row.choices, /^[-0-2]{80}$/);
    assert.equal(row.messages, 2 * row.choices.replaceAll("-", "").length);
    assert.equal(row.credits, 409 + row.messages);
    assert.equal(row.bytes, 25_984 + row.messages * 256);
    if (i % 3 === 0) assert.equal(row.messages, 0);
    if (i % 3 === 2) {
      assert.equal(row.choices.replace(/[012]/g, "*"), rows[i - 1].choices.replace(/[012]/g, "*"));
    }
  }
}

function compare(rows) {
  const groups = Object.fromEntries(names.map((name, i) => [
    name, rows.filter((r) => r.arm === name).map((r, j) => score(r, rows[j * 3])),
  ]));
  const arms = {};
  for (const [key, scores] of Object.entries(groups)) {
    const totals = Object.fromEntries(Object.keys(scores[0]).map((k) => [k, sum(scores.map((s) => s[k]))]));
    arms[key] = { ...totals, meanLatencyTicks: 2 + totals.messages / 3200 };
    assert.equal(totals.correct - arms.independent.correct, totals.repairs - totals.harms);
  }
  const contrast = (control) => interval(groups.targeted.map((s, i) => s.correct - groups[control][i].correct));
  return {
    libraries: rows.filter((r) => r.arm === "independent").map((r) => r.library),
    tasksPerArm: 1600, knownPerArm: 800, arms,
    targetedMinusIndependent: contrast("independent"),
    targetedMinusRandom: contrast("random"),
  };
}

export function analyse(rows) {
  validate(rows);
  const transfer = compare(rows.slice(0, 60));
  const primary = compare(rows.slice(60));
  assert.equal(transfer.arms.independent.correctKnown, 224);
  assert.equal(transfer.arms.independent.falseAccepts, 37);
  const { targeted, independent, random } = primary.arms;
  const decision = {
    moreRepairs: targeted.repairs > random.repairs,
    improvesOnRandom: primary.targetedMinusRandom.percentile95PerLibrary[0] > 0,
    improvesOnIndependent: primary.targetedMinusIndependent.percentile95PerLibrary[0] > 0,
    noExtraFalseAccepts: targeted.falseAccepts <= independent.falseAccepts,
  };
  return {
    protocol: "neighbor-query-v1", panelHash, runs: rows.length, events: sum(rows.map((r) => r.events)),
    resamples, decision: { ...decision, recommendTargeting: Object.values(decision).every(Boolean) },
    primary, transfer, rows,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const report = analyse(JSON.parse(await readFile(process.argv[2], "utf8")));
  console.log(JSON.stringify(report, null, 2));
}
