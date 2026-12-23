/** Score paired decisions from fully replayed event journals. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { DeterministicRng } from "../../dist/lab/index.js";
import { panelHash } from "../neighbor-query/panel.mjs";
import { caps } from "./panel.mjs";

const sum = (a) => a.reduce((x, y) => x + y, 0);
const resamples = 100_000;
const controls = ["independent", "targeted", "random"];
const symbol = (answer, truth) => Number(answer === truth);

function confidence(differences, indexes) {
  const samples = new Int32Array(resamples);
  for (let j = 0; j < indexes.length; j++) samples[Math.floor(j / 20)] += differences[indexes[j]];
  samples.sort();
  return {
    differences, meanPerLibrary: sum(differences) / 20,
    percentile95PerLibrary: [samples[2499] / 20, samples[97499] / 20],
  };
}

function tally(rows, local) {
  let correct = 0, expired = 0, repairs = 0, harms = 0, falseAccepts = 0, byAgeTwo = 0;
  const differences = rows.map((row, i) => {
    const baseline = local[i];
    let difference = 0;
    assert.equal(row.labels, baseline.labels);
    for (const [j, truth] of [...row.labels].entries()) {
      const answer = row.predictions[j];
      const ok = symbol(answer, truth), before = symbol(baseline.predictions[j], truth);
      if (answer === "x") expired++;
      if (truth === "-" && answer !== "-" && answer !== "x") falseAccepts++;
      if (ok && !before) repairs++;
      if (!ok && before) harms++;
      if (ok && row.choices[j] === "-") byAgeTwo++;
      correct += ok;
      difference += ok - before;
    }
    return difference;
  });
  assert.equal(sum(differences), repairs - harms);
  const credits = sum(rows.map((r) => r.credits));
  return {
    correct, submitted: 1600 - expired, expired, incorrect: 1600 - expired - correct, byAgeTwo,
    repairs, harms, falseAccepts, sends: sum(rows.map((r) => r.messages)), credits,
    creditsPerTask: credits / 1600, differences,
  };
}

export function check(rows) {
  assert.equal(rows.length, 340);
  assert.equal(new Set(rows.map((r) => r.runId)).size, 340);
  for (const [i, row] of rows.entries()) {
    const offset = i - i % 17, slot = i % 17;
    const local = rows[offset], full = rows[offset + 1];
    assert.equal(row.library, 30 + offset / 17);
    assert.equal(row.labels, local.labels);
    assert.match(row.labels, /^[-0-7]{80}$/);
    assert.match(row.predictions, /^[-0-7x]{80}$/);
    assert.match(row.choices, /^[-0-2]{80}$/);
    const expired = row.predictions.split("x").length - 1;
    assert.equal(expired, row.expired ?? 0);
    assert.equal(row.messages, 2 * row.choices.replaceAll("-", "").length);
    assert.equal(row.credits, 409 + row.messages - expired);
    assert.equal(row.bytes, 25_984 + (row.messages - expired) * 256);
    const reference = rows[offset + (slot < 10 ? 0 : 10)];
    assert.equal(row.configHash, reference.configHash);
    assert.equal(row.tasksHash, reference.tasksHash);
    if (slot < 3) {
      assert.equal(row.arm, controls[slot]);
      assert.equal(row.deadline, undefined);
      assert.equal(expired, 0);
      continue;
    }
    const arm = caps[(slot - 3) % 7], deadline = slot < 10 ? 3 : 2;
    assert.equal(row.arm, arm);
    assert.equal(row.deadline, deadline);
    let cap = arm === "deadline" ? (deadline === 3 ? 160 : 0) : arm;
    // A capped query stream must be a prefix of the reference requests,
    // with the exact same targets. Classification remains paired by cue.
    for (let j = 0; j < 80; j++) {
      const requested = cap > 0 && full.choices[j] !== "-";
      if (requested) cap -= 2;
      assert.equal(row.choices[j], requested ? full.choices[j] : "-");
      const answer = requested ? (deadline === 3 ? full.predictions[j] : "x") : local.predictions[j];
      assert.equal(row.predictions[j], answer);
    }
  }
}

export function analyse(rows) {
  check(rows);
  const rng = new DeterministicRng("message-budget-v1-bootstrap");
  const indexes = Uint8Array.from({ length: 20 * resamples }, () => rng.nextInt(20));
  const local = rows.filter((r) => r.arm === "independent");
  const original = controls.map((arm) => tally(rows.filter((r) => r.arm === arm), local));
  assert.deepEqual(original.map((r) => r.correct), [995, 1109, 1109]);
  assert.deepEqual(original.map((r) => r.byAgeTwo), [995, 596, 596]);
  const scores = [3, 2].flatMap((deadline) => caps.map((arm) => {
    const cells = rows.filter((r) => r.deadline === deadline && r.arm === arm);
    const { differences, ...metrics } = tally(cells, local);
    return { deadline, arm, ...metrics, gainVsLocal: confidence(differences, indexes) };
  }));
  const primary = scores.find((r) => r.arm === 32 && r.deadline === 3);
  const decision = {
    positiveLowerBound: primary.gainVsLocal.percentile95PerLibrary[0] > 0,
    noExtraFalseAccepts: primary.falseAccepts <= original[0].falseAccepts,
    noMissedDeadlines: primary.expired === 0,
  };
  return {
    protocol: "message-budget-v1", panelHash, runs: rows.length, events: sum(rows.map((r) => r.events)),
    opportunities: rows.length * 80, tasksPerArm: 1600, resamples,
    decision: { ...decision, recommendFreshTrial: Object.values(decision).every(Boolean) },
    controls: Object.fromEntries(controls.map((arm, i) => [arm, original[i]])), scores, rows,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(analyse(JSON.parse(await readFile(process.argv[2], "utf8"))), null, 2));
}
