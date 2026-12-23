/** Pair the frozen MagicBrain panel across three manifest-bound query policies. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_GENESIS_CONFIG, EvidenceStore, QUERY_POLICY_IDS, createLogicalPolicyById,
  createRunEvidenceAttestation, createRunManifest, runGenesis, verifyCompletedRunEvidence,
} from "../../dist/lab/index.js";

export const panelHash = "8c3f06b6e0c389835875325308bdfaaae31afae46b67d02e69678b7a07281d83";
const encode = (value) => value === -1 ? "-" : String(value);

export function cell({ library, templates, samples }, arm) {
  const config = structuredClone(DEFAULT_GENESIS_CONFIG);
  config.randomization = "paired-v2";
  config.agents = 4;
  config.ticks = config.checkpointEvery = 85;
  config.seed = "neighbor-query-v1-" + library;
  Object.assign(config.taskStream, {
    families: ["memory_recall"], deadlineTicks: 3, realizationSeed: config.seed,
    recognition: { templates, samples },
  });
  const policyId = QUERY_POLICY_IDS[arm];
  const manifest = createRunManifest(config, "U000" + (arm + 1), { policyId });
  return { config, manifest };
}

export async function replayCell(root, spec, mode) {
  const { runId, universeId, experimentId, policyId } = spec.manifest;
  if (mode === "run") {
    await runGenesis({ runsRoot: root, universeId, config: spec.config, policy: createLogicalPolicyById(policyId) });
  }
  const store = await EvidenceStore.openExisting(root, experimentId, universeId, runId);
  const { manifest, config, summary, metrics, replay } = await verifyCompletedRunEvidence(store);
  assert.deepEqual(manifest, spec.manifest);
  assert.deepEqual(config, spec.config);
  const attestation = createRunEvidenceAttestation(manifest, config, summary, metrics);
  assert.deepEqual(await store.readFinalAttestation(), attestation);
  return { state: replay.state, manifest, attestation, summary, config };
}

export async function readCell(root, lib, arm, mode) {
  const { state, manifest, attestation, summary, config } = await replayCell(root, cell(lib, arm), mode);
  const { runId, policyId } = manifest;
  const { agents, submissions, tasks, messages, links, resourceSpent } = state;
  const roster = Object.keys(agents).sort();
  assert.ok(roster.every((id) => agents[id].active && agents[id].violations === 0));
  assert.equal(Object.keys(links).length, 3);
  assert.deepEqual(summary.exposure.retired, []);
  assert.equal(Object.keys(tasks).length, 80);
  assert.equal(summary.latestMetrics.tasksCompleted, 80);
  const traffic = Object.values(messages);
  assert.equal(roster.reduce((n, id) => n + (agents[id].actionCounts.send ?? 0), 0), traffic.length);
  assert.equal(resourceSpent.credits, 80 * 5 + 3 * 3 + traffic.length);
  assert.equal(resourceSpent.bandwidthBytes, 80 * 320 + 3 * 128 + traffic.length * 256);
  const answers = Object.values(submissions).sort((a, b) => a.submittedTick - b.submittedTick);
  assert.equal(answers.length, 80);
  const byTask = new Map(answers.map((s) => [s.taskId, s]));
  let predictions = "", choices = "";
  const order = Object.values(tasks).sort((a, b) => a.createdTick - b.createdTick);
  for (const [index, task] of order.entries()) {
    assert.equal(task.createdTick, 2 + index);
    assert.equal(task.deadlineTick, task.createdTick + 3);
    const submission = byTask.get(task.id);
    assert.equal(submission.agentId, roster[0]);
    assert.equal(submission.accepted, submission.result === lib.samples[index].label);
    assert.equal(task.completedTick, submission.submittedTick);
    assert.ok(task.completedTick <= task.deadlineTick && task.completedTick <= config.ticks);
    predictions += encode(submission.result);
    const sends = traffic.filter((m) => m.payload.taskId === task.id).sort((a, b) => a.sentTick - b.sentTick);
    assert.equal(submission.latencyTicks, sends.length ? 3 : 2);
    if (sends.length) {
      assert.equal(sends.length, 2);
      const [request, reply] = sends;
      assert.equal(request.payload.kind, "request");
      assert.equal(request.sentTick, task.createdTick);
      assert.equal(request.senderId, roster[0]);
      assert.equal(reply.payload.kind, "measurement");
      assert.equal(reply.sentTick, task.createdTick + 1);
      assert.equal(reply.senderId, request.recipientId);
      assert.equal(reply.recipientId, roster[0]);
      assert.match(reply.payload.values, /^[01]{32}$/);
      assert.ok(sends.every((m) => m.linkUsedEventId && m.sentTick === m.deliveredTick));
      choices += String(roster.indexOf(request.recipientId) - 1);
    } else {
      choices += "-";
    }
  }
  assert.match(predictions, /^[-0-7]{80}$/);
  assert.match(choices, /^[-0-2]{80}$/);
  assert.equal(traffic.length, choices.replaceAll("-", "").length * 2);
  if (!arm) assert.equal(traffic.length, 0);
  return {
    library: lib.library, arm: policyId.split("-")[1],
    labels: lib.samples.map((s) => encode(s.label)).join(""), predictions, choices,
    messages: traffic.length, credits: resourceSpent.credits, bytes: resourceSpent.bandwidthBytes,
    tasksHash: summary.exposure.tasksHash, configHash: manifest.configHash, runId,
    events: summary.events, finalEventHash: summary.finalEventHash, commitment: attestation.commitment,
  };
}

export async function readPanel(path) {
  const bytes = await readFile(path);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), panelHash);
  return JSON.parse(bytes);
}

async function run(path, root, mode) {
  assert.ok(mode === "run" || mode === "verify", "Usage: panel.mjs PANEL.json RUNS_ROOT run|verify");
  const { libraries } = await readPanel(path);
  const rows = [];
  for (const lib of libraries) {
    const triplet = await Promise.all(QUERY_POLICY_IDS.map((_, i) => readCell(root, lib, i, mode)));
    assert.equal(new Set(triplet.map((r) => r.configHash)).size, 1);
    assert.equal(new Set(triplet.map((r) => r.tasksHash)).size, 1);
    assert.equal(triplet[1].choices.replace(/[012]/g, "*"), triplet[2].choices.replace(/[012]/g, "*"));
    rows.push(...triplet);
    console.error(rows.length, "/ 120 replayed", lib.library);
  }
  console.log(JSON.stringify(rows));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await run(...process.argv.slice(2));
}
