import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { DeterministicRng, PRIMARY_FLIGHT_POLICY_IDS } from "../../dist/lab/index.js";
import { chooseFlight, clearanceSquared } from "../../dist/lab/flight.js";
import { revision, seeds, shifts, sourceDigest } from "./scenes.mjs";

const names = PRIMARY_FLIGHT_POLICY_IDS.map((id) => id.split("-")[1]);
const sum = (values) => values.reduce((s, v) => s + v, 0);
const encode = (id) => id < 0 ? "-" : String(id);
const n = 100_000;

function interval(deltas) {
  const draws = new Int32Array(n);
  const rng = new DeterministicRng("flight-fork-bootstrap-v1");
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < deltas.length; j++) draws[i] += deltas[rng.nextInt(deltas.length)];
  }
  draws.sort();
  return {
    deltas, meanPerWorld: sum(deltas) / seeds.length,
    percentile95PerWorld: [draws[2499] / seeds.length, draws[97499] / seeds.length],
  };
}

function count(world, arm) {
  const row = world.runs[arm];
  const local = world.runs[0];
  const { policy, choices, ages, tested, messages, credits } = row;
  assert.equal(policy, names[arm]);
  assert.match(choices, /^[-012x]{40}$/);
  assert.match(ages, /^[23x]{40}$/);
  assert.match(tested, /^[1357]{40}$/);
  assert.equal(row.configHash, local.configHash);
  assert.equal(row.tasksHash, local.tasksHash);
  assert.match(row.runId, /^run-[a-f0-9]{32}$/);
  assert.match(row.commitment, /^sha256:[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(row.events) && row.events > 0);
  for (const v of [row.tasksHash, row.configHash, row.finalEventHash]) assert.match(v, /^[a-f0-9]{64}$/);
  const stats = {
    correct: 0, expired: 0, repaired: 0, spoiled: 0, falseClearances: 0,
    untested: 0, untestedFeasible: 0, feasibleWithoutTimelyDecision: 0,
    submittedByTwo: 0, submittedAtThree: 0, messages, credits,
  };
  let sends = 0;
  for (const [i, scores] of world.grid.entries()) {
    const expected = world.reference[i];
    assert.equal(expected, encode(chooseFlight(scores)));
    const held = scores[0] >= clearanceSquared;
    const push = policy === "adaptive" && world.deadline === 2;
    const wait = (policy === "adaptive" || policy === "request") && !push && !held;
    sends += push ? 2 : wait ? 4 : 0;
    const mask = policy === "exhaustive" || push || wait ? 7 : held ? 1 : world.scenes[i][1] >= 0 ? 3 : 5;
    assert.equal(Number(tested[i]), mask);
    const late = wait && world.deadline === 2;
    const age = wait ? 3 : 2;
    assert.equal(ages[i], late ? "x" : String(age));
    const available = scores.map((v, j) => mask & (1 << j) ? v : -1);
    const answer = choices[i];
    assert.equal(answer, late ? "x" : encode(chooseFlight(available)));
    const correct = answer === expected;
    const before = local.choices[i] === expected;
    if (correct) stats.correct++;
    if (late) stats.expired++;
    else if (age === 2) stats.submittedByTwo++;
    else stats.submittedAtThree++;
    if (correct && !before) stats.repaired++;
    if (!correct && before) stats.spoiled++;
    if (!late && answer !== "-" && scores[Number(answer)] < clearanceSquared) stats.falseClearances++;
    for (let k = 0; k < 3; k++) {
      const unseen = available[k] < 0;
      const feasible = scores[k] >= clearanceSquared;
      if (unseen) stats.untested++;
      if (unseen && feasible) stats.untestedFeasible++;
      if (feasible && (unseen || late)) stats.feasibleWithoutTimelyDecision++;
    }
  }
  assert.equal(messages, sends);
  assert.equal(credits, 6 + 40 * 5 - stats.expired + (120 - stats.untested) * 3 + sends);
  assert.equal(stats.submittedByTwo + stats.submittedAtThree + stats.expired, 40);
  return stats;
}

function compare(worlds, deadline) {
  const arms = {};
  const byWorld = worlds.map((world, index) => {
    assert.equal(world.seed, seeds[index]);
    assert.equal(world.deadline, deadline);
    assert.deepEqual(world.scenes, shifts(world.seed));
    assert.equal(world.motionHash, worlds[0].motionHash);
    assert.match(world.reference, /^[-012]{40}$/);
    assert.match(world.refined, /^[-012]{40}$/);
    for (const matrix of [world.grid, world.refinedMicrometres]) {
      assert.equal(matrix.length, 40);
      assert.ok(matrix.every((v) => v.length === 3 && v.every((d) => Number.isSafeInteger(d) && d >= 0)));
    }
    assert.equal(world.runs.length, names.length);
    return names.map((_, arm) => count(world, arm));
  });
  const correct = byWorld.map((stats) => stats[0].correct);
  for (const [i, name] of names.entries()) {
    const totals = {};
    for (const k of Object.keys(byWorld[0][i])) totals[k] = sum(byWorld.map((row) => row[i][k]));
    assert.equal(totals.correct - sum(correct), totals.repaired - totals.spoiled);
    arms[name] = totals;
  }
  const margin = (index) => interval(byWorld.map((stats, j) => stats[index].correct - correct[j]));
  const refineDisagreements = sum(worlds.map((w) => [...w.reference].filter((r, i) => w.refined[i] !== r).length));
  const maxRefineDifferenceUm = Math.max(...worlds.flatMap((w) => w.grid.flatMap((row, i) => (
    row.map((score, k) => Math.abs(Math.round(Math.sqrt(score)) - w.refinedMicrometres[i][k]))
  ))));
  return {
    deadline, scheduledSeconds: deadline * 3 / 10, scenes: 800, arms, refineDisagreements, maxRefineDifferenceUm,
    noFeasible: sum(worlds.map((w) => [...w.reference].filter((r) => r === "-").length)),
    adaptiveMinusLocal: margin(3), requestMinusLocal: margin(2),
  };
}

export function analyse(data) {
  assert.equal(data.revision, revision);
  assert.equal(data.sourceDigest, sourceDigest);
  const { worlds } = data;
  assert.equal(worlds.length, 40);
  const runs = worlds.flatMap((w) => w.runs);
  assert.equal(new Set(runs.map((r) => r.runId)).size, 160);
  assert.equal(new Set(runs.map((r) => r.configHash)).size, 40);
  assert.equal(new Set(runs.map((r) => r.tasksHash)).size, 40);
  const two = compare(worlds.slice(0, 20), 2);
  const three = compare(worlds.slice(20), 3);
  const changes = [];
  for (const [i, early] of worlds.slice(0, 20).entries()) {
    const late = worlds[i + 20];
    assert.deepEqual(early.scenes, late.scenes);
    for (const [j, shift] of early.scenes.entries()) {
      if (early.reference[j] !== late.reference[j]) {
        changes.push({
          seed: early.seed, index: j, shift, early: early.reference[j], late: late.reference[j],
          earlyGapUm: early.refinedMicrometres[j], lateGapUm: late.refinedMicrometres[j],
        });
      }
    }
  }
  const adaptiveClearsLocal = [two, three].every((r) => r.adaptiveMinusLocal.percentile95PerWorld[0] > 0
    && !r.arms.adaptive.spoiled && !r.arms.adaptive.falseClearances);
  const exhaustiveDominates = [two, three].every(({ arms }) => arms.exhaustive.correct >= arms.adaptive.correct
    && arms.exhaustive.credits < arms.adaptive.credits);
  return {
    protocol: "flight-fork-v1", revision, sourceDigest, runs: runs.length, events: sum(runs.map((r) => r.events)),
    resamples: n, two, three, decision: { adaptiveClearsLocal, exhaustiveDominates },
    changedScenes: changes.length, changes, worlds,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const report = analyse(JSON.parse(await readFile(process.argv[2], "utf8")));
  const { changes, worlds, ...summary } = report;
  const lines = (items) => items.map((item) => "    " + JSON.stringify(item)).join(",\n");
  console.log(JSON.stringify(summary, null, 2).slice(0, -2)
    + ',\n  "changes": [\n' + lines(changes) + '\n  ],\n  "worlds": [\n' + lines(worlds) + '\n  ]\n}');
}
