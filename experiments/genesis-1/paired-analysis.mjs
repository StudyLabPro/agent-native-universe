/** Rebuild the fixed 5 x 5 readout directly from protocol-verified evidence. */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import {
  BASELINE_CENTRAL_DISPATCH_ID, BASELINE_FIXED_ROLES_ID, BASELINE_NO_LINKS_ID,
  DEFAULT_GENESIS_CONFIG, EvidenceStore, LAB_PAIRED_ENGINE_VERSION, LAB_POLICY_ID,
  createRunEvidenceAttestation, createRunManifest, verifyCompletedRunEvidence, zeroCostConfig,
} from "../../dist/lab/index.js";

const policies = {
  A: LAB_POLICY_ID, C: LAB_POLICY_ID, D: BASELINE_NO_LINKS_ID,
  E: BASELINE_CENTRAL_DISPATCH_ID, F: BASELINE_FIXED_ROLES_ID,
};
export const arms = Object.freeze(Object.keys(policies));
export const seeds = Object.freeze(["default", "s02", "s03", "s04", "s05"].map((s) => "genesis-1-" + s));

/** Select by expected identity. No comparison.json or caller-supplied arm label is trusted. */
export function expectedConfig(seed, arm) {
  assert.ok(arms.includes(arm) && seeds.includes(seed), "Unexpected protocol arm or seed");
  const config = arm === "C" ? zeroCostConfig(DEFAULT_GENESIS_CONFIG) : structuredClone(DEFAULT_GENESIS_CONFIG);
  config.seed = config.taskStream.realizationSeed = seed;
  config.randomization = "paired-v2";
  config.ticks = 600;
  return config;
}

export function expectedRun(seed, arm) {
  const config = expectedConfig(seed, arm);
  const universeId = "U000" + (arms.indexOf(arm) + 1);
  return createRunManifest(config, universeId, { policyId: policies[arm] });
}

export async function verifyArm(root, seed, arm) {
  const expected = expectedRun(seed, arm);
  const store = await EvidenceStore.openExisting(root, expected.experimentId, expected.universeId, expected.runId);
  const { manifest, config, summary, metrics, replay } = await verifyCompletedRunEvidence(store);
  assert.deepEqual(manifest, expected);
  const attestation = createRunEvidenceAttestation(manifest, config, summary, metrics);
  assert.deepEqual(await store.readFinalAttestation(), attestation);
  const tasks = Object.values(replay.state.tasks);
  const load = tasks.filter(({ createdTick }) => createdTick >= 401 && createdTick <= 575);
  const accepted = new Set(Object.values(replay.state.submissions).filter((s) => s.accepted).map((s) => s.taskId));
  const expired = tasks.filter((t) => t.status === "expired").length;
  const last = summary.latestMetrics;
  assert.equal(last.tasksCreated, tasks.length);
  assert.equal(last.tasksCompleted, accepted.size);
  assert.equal(last.taskSuccessRatePpm, Math.floor(1_000_000 * accepted.size / tasks.length));
  assert.equal(tasks.length, 1203, "Backlog changed the fixed task stream");
  assert.equal(load.length, 700);
  assert.equal(summary.exposure.retired.length, 3);
  assert.ok(summary.exposure.retired.every((r) => r.tick === 300));
  return {
    seed, arm, runId: manifest.runId, universeId: manifest.universeId, configHash: manifest.configHash,
    commitment: attestation.commitment, finalEventHash: summary.finalEventHash,
    finalStateHash: summary.finalStateHash, events: summary.events, exposure: summary.exposure,
    created: tasks.length, accepted: accepted.size, expired, pending: tasks.length - accepted.size - expired,
    loadCreated: load.length, loadAccepted: load.filter((task) => accepted.has(task.id)).length,
    p95Ticks: last.p95LatencyTicks, creditsPerAcceptedTaskPpm: last.creditsPerAcceptedTaskPpm,
  };
}

const sum = (xs) => xs.reduce((x, y) => x + y, 0);
const mean = (xs) => sum(xs) / xs.length;

/** Enumerate all 5^5 resamples of whole seed pairs. No task-level resampling. */
export function pairedStats(differences, denominator) {
  assert.equal(differences.length, seeds.length);
  assert.ok(Number.isSafeInteger(denominator) && denominator > 0);
  assert.ok(differences.every((d) => Number.isSafeInteger(d) && Math.abs(d) <= denominator));
  const n = differences.length;
  const resamples = [0];
  let sums = resamples;
  for (let i = 0; i < n; i++) sums = sums.flatMap((total) => differences.map((d) => total + d));
  sums.sort((a, b) => a - b);
  const points = (s) => 100 * s / (denominator * n);
  const quantile = (q) => points(sums[Math.ceil(q * sums.length) - 1]);
  const wins = differences.filter((d) => d > 0).length;
  const losses = differences.filter((d) => d < 0).length;
  // Two-sided exact sign test conditional on non-ties, under fair independent signs.
  let counts = [0];
  for (let i = 0; i < wins + losses; i++) counts = counts.flatMap((s) => [s - 1, s + 1]);
  return {
    differences, denominator, wins, losses, ties: n - wins - losses,
    meanDifferencePP: points(sum(differences)), resamples: sums.length,
    percentile95PP: [quantile(0.025), quantile(0.975)],
    twoSidedSignP: counts.filter((s) => Math.abs(s) >= Math.abs(wins - losses)).length / counts.length,
  };
}

export function analyse(rows) {
  assert.equal(rows.length, arms.length * seeds.length, "Full panel required");
  const byId = new Map();
  for (const row of rows) {
    const expected = expectedRun(row.seed, row.arm);
    assert.equal(row.runId, expected.runId);
    assert.equal(row.configHash, expected.configHash);
    assert.equal(row.universeId, expected.universeId);
    assert.ok(!byId.has(row.runId), "Duplicate run");
    assert.ok(row.exposure && row.exposure.tasksHash && row.exposure.retired.length === 3, "Missing exposure");
    assert.equal(row.created, 1203);
    assert.equal(row.loadCreated, 700);
    byId.set(row.runId, row);
  }
  const get = (s, a) => byId.get(expectedRun(s, a).runId);
  for (const seed of seeds) for (const a of arms) {
    assert.deepEqual(get(seed, a).exposure, get(seed, "A").exposure, "Unmatched world");
  }
  const delta = (key) => seeds.map((s) => get(s, "A")[key] - get(s, "D")[key]);
  const estimates = {};
  for (const a of arms) {
    const sample = seeds.map((s) => get(s, a));
    estimates[a] = {
      successPct: 100 * mean(sample.map((r) => r.accepted)) / 1203,
      loadSuccessPct: 100 * mean(sample.map((r) => r.loadAccepted)) / 700,
      p95TicksBySeed: sample.map((r) => r.p95Ticks),
      expiriesBySeed: sample.map((r) => r.expired),
    };
  }
  return {
    design: "paired-v2", engineVersion: LAB_PAIRED_ENGINE_VERSION,
    unit: "world seed", seeds, ticks: 600, agents: 16, loadWindow: [401, 575],
    estimates, AminusD: pairedStats(delta("accepted"), 1203),
    loadAminusD: pairedStats(delta("loadAccepted"), 700),
    rows: seeds.flatMap((s) => arms.map((a) => get(s, a))),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.equal(process.argv.length, 3, "Usage: node experiments/genesis-1/paired-analysis.mjs ./runs");
  const rows = [];
  for (const arm of arms) for (const seed of seeds) {
    rows.push(await verifyArm(process.argv[2], seed, arm));
  }
  console.log(JSON.stringify(analyse(rows), null, 2));
}
