/** Execute and replay the frozen queue panel. No data-bearing launch parameters. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  DEFAULT_GENESIS_CONFIG, EvidenceStore, QUEUE_POLICY_IDS,
  createLogicalPolicyById, createRunEvidenceAttestation, createRunManifest,
  runGenesis, verifyCompletedRunEvidence,
} from "../../dist/lab/index.js";

export const seeds = Array.from({ length: 30 }, (_, i) => "visibility-v1-" + String(i + 1).padStart(2, "0"));
export const panel = seeds.flatMap((seed) => QUEUE_POLICY_IDS.map((policyId, index) => {
  const [, scheme, visibility] = policyId.split("-");
  const config = structuredClone(DEFAULT_GENESIS_CONFIG);
  config.randomization = "paired-v2";
  config.seed = config.taskStream.realizationSeed = seed;
  config.ticks = config.checkpointEvery = 600;
  config.initialResources.credits = 10_000;
  const manifest = createRunManifest(config, "U000" + (index + 1), { policyId });
  return { seed, scheme, visibility, manifest, config };
}));

export async function verifyCell(root, cell) {
  const { seed, scheme, visibility, manifest: expected } = cell;
  const { experimentId, universeId, runId } = expected;
  const store = await EvidenceStore.openExisting(root, experimentId, universeId, runId);
  const { manifest, config, metrics, replay, summary } = await verifyCompletedRunEvidence(store);
  assert.deepEqual(manifest, expected);
  assert.deepEqual(config, cell.config);
  const attestation = createRunEvidenceAttestation(manifest, config, summary, metrics);
  assert.deepEqual(await store.readFinalAttestation(), attestation);
  const { tasks, messages, agents, submissions } = replay.state;
  assert.ok(Object.values(agents).every((a) => !a.violations), "Policy violation");
  const work = Object.values(tasks);
  const accepted = work.filter((t) => t.status === "completed");
  assert.ok(accepted.every((t) => t.completedTick <= t.deadlineTick && t.completedTick <= 600));
  assert.equal(accepted.length, Object.values(submissions).filter((s) => s.accepted).length);
  assert.equal(accepted.length, summary.latestMetrics.tasksCompleted);
  assert.equal(work.length, 1203);
  assert.equal(summary.exposure.retired.length, 3);
  assert.ok(summary.exposure.retired.every((a) => a.tick === 300));
  const expired = work.filter((t) => t.status === "expired").length;
  const load = work.filter((t) => t.createdTick >= 401 && t.createdTick <= 575);
  assert.equal(load.length, 700);
  const sent = Object.values(messages);
  const counts = { report: 0, assignment: 0, referral: 0 };
  const byTask = new Map();
  for (const message of sent) {
    const { taskId, kind } = message.payload;
    assert.ok(Object.hasOwn(tasks, taskId) && Object.hasOwn(counts, kind));
    assert.equal(message.deliveredTick, message.sentTick);
    assert.ok(message.linkUsedEventId && message.senderId !== message.recipientId);
    counts[kind]++;
    const used = 1 + (byTask.get(taskId) ?? 0);
    assert.ok(used <= 4, "Message limit exceeded");
    byTask.set(taskId, used);
  }
  if (scheme !== "central") assert.equal(counts.report + counts.assignment, 0);
  if (scheme !== "peer" || visibility === "full") assert.equal(counts.referral, 0);
  const curve = metrics.map(({ tick, tasksCompleted }) => ({
    tick, accepted: tasksCompleted, messages: sent.filter((m) => m.deliveredTick <= tick).length,
  }));
  return {
    seed, scheme, visibility, created: work.length, accepted: accepted.length,
    expired, pending: work.length - expired - accepted.length, messages: sent.length, counts,
    loadAccepted: load.filter((t) => t.status === "completed").length,
    p95Ticks: summary.latestMetrics.p95LatencyTicks, curve,
    runId, configHash: manifest.configHash, events: summary.events,
    exposure: summary.exposure, commitment: attestation.commitment, finalEventHash: summary.finalEventHash,
  };
}

async function processCell(root, index, mode) {
  const cell = panel[index];
  const { universeId, policyId, runId, experimentId } = cell.manifest;
  const store = new EvidenceStore(root, experimentId, universeId, { runId });
  if (mode === "run" && !(await store.readFinalAttestation())) {
    await runGenesis({ runsRoot: root, universeId, config: cell.config, policy: createLogicalPolicyById(policyId) });
  }
  return verifyCell(root, cell);
}

const self = fileURLToPath(import.meta.url);
const execute = promisify(execFile);
async function readPanel(root, concurrency, mode) {
  assert.ok(Number.isInteger(concurrency) && concurrency > 0 && concurrency <= 12);
  assert.ok(mode === "run" || mode === "verify");
  const rows = [];
  let next = 0, completed = 0;
  async function worker() {
    while (next < panel.length) {
      const index = next++;
      const { stdout } = await execute(process.execPath, [self, "--cell", root, String(index), mode], {
        timeout: 900_000, killSignal: "SIGKILL", encoding: "utf8",
      });
      const cell = JSON.parse(stdout);
      assert.equal(cell.runId, panel[index].manifest.runId);
      rows[index] = cell;
      console.error(++completed, "/", panel.length, "replayed", cell.seed, cell.visibility, cell.scheme);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return rows;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] === "--cell") {
    console.log(JSON.stringify(await processCell(process.argv[3], Number(process.argv[4]), process.argv[5])));
  } else {
    assert.ok([3, 4, 5].includes(process.argv.length), "Usage: visibility-panel.mjs ROOT [WORKERS [run|verify]]");
    const rows = await readPanel(resolve(process.argv[2]), Number(process.argv[3] ?? 1), process.argv[4] ?? "run");
    console.log(JSON.stringify(rows));
  }
}
