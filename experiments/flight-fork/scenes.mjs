/** Read only the pinned public flight model from the caller's local Eco repo. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DEFAULT_GENESIS_CONFIG, DeterministicRng, FLIGHT_POLICY_IDS, createRunManifest } from "../../dist/lab/index.js";

export const revision = "6bd3f0a7e7680fd5e6443dcf29efbb490ee81d9b";
export const sourceDigest = "966b91faffd60d8d202b89f04a8412b88f56b8c572a7b9223c82b7a9ba6c0cbe";
const moves = [null, "bird", "drone"];
const axes = ["x", "y", "z"];
export const seeds = Array.from({ length: 20 }, (_, i) => "flight-fork-v1-" + String(i + 1).padStart(2, "0"));

export async function loadFlight(repo) {
  const code = execFileSync("git", ["-C", repo, "show", revision + ":apps/magic-science/static/perception.js"]);
  assert.equal(createHash("sha256").update(code).digest("hex"), sourceDigest);
  const portal = await import("data:text/javascript;base64," + code.toString("base64"));
  assert.equal(portal.duration, 3.6);
  return portal;
}

export function sampleMotion({ track, duration }, deadline) {
  const delay = deadline * 3 / 10;
  return moves.map((move) => {
    const grid = [];
    for (let i = 0; i <= 240; i++) {
      const time = i * (duration / 240);
      const bird = track("bird", time, move, delay), drone = track("drone", time, move, delay);
      for (const axis of axes) grid.push(Math.round((bird[axis] - drone[axis]) * 1e6) || 0);
    }
    return grid;
  });
}

export function shifts(seed) {
  const rng = new DeterministicRng(seed);
  return Array.from({ length: 40 }, () => [750, 1250, 850].map((bound) => rng.nextInt(2 * bound + 1) - bound));
}

/** A continuous, unrounded cross-check with the portal's own refinement. */
export function refined({ track, closestPass }, deadline, shift) {
  const delay = deadline * 3 / 10;
  const gaps = moves.map((move) => closestPass((time) => {
    const bird = track("bird", time, move, delay);
    axes.forEach((axis, i) => { bird[axis] += shift[i] / 1000; });
    return bird;
  }, (time) => track("drone", time, move, delay)).gap);
  const lift = gaps[1] >= gaps[2] ? 1 : 2;
  return { gaps, best: gaps[0] >= .85 ? 0 : gaps[lift] >= .85 ? lift : -1 };
}

export function cell(seed, profiles, scenes, deadline, policyId) {
  const config = structuredClone(DEFAULT_GENESIS_CONFIG);
  config.randomization = "paired-v2";
  config.agents = 3;
  config.seed = seed;
  config.ticks = config.checkpointEvery = scenes.length + 5;
  Object.assign(config.taskStream, {
    families: ["concurrency"], realizationSeed: seed, deadlineTicks: deadline,
    flight: { profiles, scenes },
  });
  const universeId = "U000" + (FLIGHT_POLICY_IDS.indexOf(policyId) + 1);
  return { config, manifest: createRunManifest(config, universeId, { policyId }) };
}
