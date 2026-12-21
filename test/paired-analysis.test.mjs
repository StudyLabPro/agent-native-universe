import test from "node:test";
import assert from "node:assert/strict";
import { analyse, arms, expectedRun, pairedStats, seeds } from "../experiments/genesis-1/paired-analysis.mjs";

test("exact enumeration resamples whole pairs and discards ties only for the sign test", () => {
  const same = pairedStats([0, 0, 0, 0, 0], 1203);
  assert.equal(same.resamples, 3125);
  assert.equal(same.twoSidedSignP, 1);
  assert.deepEqual(same.percentile95PP, [0, 0]);
  const wins = pairedStats([1, 1, 1, 1, 1], 100);
  assert.equal(wins.meanDifferencePP, 1);
  assert.equal(wins.twoSidedSignP, 2 / 32);
  assert.deepEqual(wins.percentile95PP, [1, 1]);
  assert.equal(pairedStats([-2, -1, -1, -1, 0], 100).twoSidedSignP, 2 / 16);
  assert.equal(pairedStats([-2, -1, 1, 2, 0], 100).twoSidedSignP, 1);
  assert.throws(() => pairedStats([1, 2], 100));
  assert.throws(() => pairedStats([0, 1, 0, 9, 0], 5));
});

test("the fixed panel has 25 unique manifests and will not summarize an incomplete run", () => {
  const ids = seeds.flatMap((seed) => arms.map((arm) => expectedRun(seed, arm).runId));
  assert.equal(new Set(ids).size, 25);
  assert.throws(() => expectedRun(seeds[0], "B"));
  assert.throws(() => expectedRun("unknown", "A"));
  assert.throws(() => analyse([]), /Full panel/);
});
