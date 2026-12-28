/** Paired library bootstrap and a confusion table that preserves genuine timeouts. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { DeterministicRng } from "../../dist/lab/index.js";
import { arms, panelHash } from "./panel.mjs";

const sum = (values) => values.reduce((a, b) => a + b, 0);
const size = 40, resamples = 100_000;

function tally(rows, local, deadline) {
  let correct = 0, incorrect = 0, expired = 0, rejected = 0, falseAccepts = 0;
  let unknowns = 0, rejectedKnown = 0, repairs = 0, harms = 0, sends = 0;
  const byLibrary = rows.map((r, i) => {
    let hits = 0;
    for (const [j, truth] of [...r.labels].entries()) {
      if (deadline && deadline !== r.deadline[j]) continue;
      if (r.choices[j] !== "-") sends += 2;
      const prediction = r.predictions[j];
      const before = local[i].predictions[j] === truth;
      const after = prediction === truth;
      if (prediction === "x") expired++;
      else if (after) hits++;
      else incorrect++;
      if (prediction === "-") {
        rejected++;
        if (truth !== "-") rejectedKnown++;
      }
      if (truth === "-") {
        unknowns++;
        if (prediction !== "x" && !after) falseAccepts++;
      }
      if (!before && after) repairs++;
      if (before && !after) harms++;
    }
    correct += hits;
    return hits;
  });
  const tasks = size * (deadline ? 40 : 80);
  assert.equal(tasks, correct + expired + incorrect);
  // Strata exclude the three one-off paid connections per library.
  const credits = 5 * tasks + sends - expired + (deadline ? 0 : 9 * size);
  const bytes = 320 * tasks + 256 * (sends - expired) + (deadline ? 0 : 384 * size);
  if (!deadline) {
    assert.equal(sum(rows.map((r) => r.credits)), credits);
    assert.equal(sum(rows.map((r) => r.bytes)), bytes);
    assert.equal(sum(rows.map((r) => r.messages)), sends);
  }
  return { tasks, correct, incorrect, expired, rejected, rejectedKnown, unknowns,
    falseAccepts, repairs, harms, sends, credits, bytes, byLibrary };
}

function paired(gated, baseline, indexes) {
  const differences = gated.byLibrary.map((n, i) => n - baseline.byLibrary[i]);
  const samples = new Int32Array(resamples);
  for (let i = 0; i < samples.length; i++) {
    for (let j = 0; j < size; j++) samples[i] += differences[indexes[i * size + j]];
  }
  samples.sort();
  return {
    differences, mean: sum(differences) / size,
    percentile97_5: [samples[1249] / size, samples[98749] / size],
  };
}

export function check(rows) {
  assert.equal(rows.length, 3 * size);
  assert.equal(new Set(rows.map((r) => r.runId)).size, rows.length);
  assert.equal(new Set(rows.map((r) => r.tasksHash)).size, size);
  for (const [i, r] of rows.entries()) {
    const local = rows[i - i % 3];
    assert.equal(r.library, 50 + Math.floor(i / 3));
    assert.equal(r.arm, arms[i % 3]);
    assert.deepEqual(r.deadline, local.deadline);
    assert.equal(r.deadline.length, 80);
    for (const d of [2, 3]) assert.equal(r.deadline.filter((t) => t === d).length, 40);
    for (const k of ["labels", "tasksHash", "configHash"]) assert.equal(r[k], local[k]);
    assert.match(r.labels, /^[-0-7]{80}$/);
    assert.equal(r.labels.replaceAll("-", "").length, 40);
    assert.match(r.predictions, /^[-0-7x]{80}$/);
    assert.match(r.choices, /^[-0-2]{80}$/);
    assert.equal(r.credits, 409 + r.messages - r.expired);
    assert.equal(r.bytes, 25_984 + (r.messages - r.expired) * 256);
    assert.equal(r.expired, r.predictions.split("x").length - 1);
    assert.equal(r.messages, 2 * r.choices.replaceAll("-", "").length);
    assert.ok(r.messages <= (r.arm === 0 ? 0 : 32));
    for (const [j, d] of r.deadline.entries()) {
      const asked = r.choices[j] !== "-";
      const late = asked && d === 2;
      assert.equal(r.predictions[j] === "x", late);
      if (late) assert.equal(r.arm, 32);
      if (!asked) assert.equal(r.predictions[j], local.predictions[j]);
      if (r.arm === "deadline-32" && d === 3 && rows[i - 1].choices[j] !== "-") {
        assert.equal(r.choices[j], rows[i - 1].choices[j]);
        assert.equal(r.predictions[j], rows[i - 1].predictions[j]);
      }
    }
  }
}

export function analyse(rows) {
  check(rows);
  const local = rows.filter((r) => r.arm === 0);
  const scores = arms.map((arm) => {
    const entries = rows.filter((r) => r.arm === arm);
    return { arm, all: tally(entries, local), two: tally(entries, local, 2), three: tally(entries, local, 3) };
  });
  const [silence, old, gated] = scores.map((s) => s.all);
  const rng = new DeterministicRng("mixed-deadlines-v1-bootstrap");
  const indexes = Uint8Array.from({ length: size * resamples }, () => rng.nextInt(size));
  const vsSilence = paired(gated, silence, indexes), vsOld = paired(gated, old, indexes);
  assert.equal(sum(vsSilence.differences), gated.repairs - gated.harms);
  const checks = {
    beatsSilence: vsSilence.percentile97_5[0] > 0,
    beatsOld: vsOld.percentile97_5[0] > 0,
    noExtraFalseAccepts: gated.falseAccepts <= silence.falseAccepts,
    noMissedDeadlines: gated.expired === 0,
  };
  return {
    protocol: "mixed-deadlines-v1", panelHash, libraries: size, resamples,
    runs: rows.length, opportunities: rows.length * 80, events: sum(rows.map((r) => r.events)),
    decision: { ...checks, retain: Object.values(checks).every(Boolean) },
    vsSilence, vsOld, scores, rows,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(analyse(JSON.parse(await readFile(process.argv[2], "utf8"))), null, 2));
}
