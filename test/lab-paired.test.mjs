import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_GENESIS_CONFIG, EvidenceStore, LAB_PAIRED_ENGINE_VERSION, assertReplayConfiguration,
  createRunManifest, hashValue, verifyRunEvidenceAttestationLocalConsistency,
} from "../dist/lab/index.js";
import { assertMatchedExposures, experimentStreams, resolveOrder } from "../dist/lab/randomization.js";
import { runLabCli } from "../dist/lab/runner.js";

function fixture() {
  const config = structuredClone(DEFAULT_GENESIS_CONFIG);
  config.randomization = "paired-v2";
  config.taskStream.realizationSeed = config.seed;
  config.ticks = 12;
  config.agents = 6;
  return config;
}

test("paired and historical runs have distinct deterministic identities and semantics", () => {
  const config = fixture();
  const legacy = structuredClone(config);
  delete legacy.randomization;
  const past = createRunManifest(legacy, "U0001");
  assert.equal(past.runId, "run-57d19f496f30a41c7a0df261348ee40a");
  const current = createRunManifest(config, "U0001");
  assert.notEqual(current.runId, past.runId);
  assert.equal(current.engineVersion, LAB_PAIRED_ENGINE_VERSION);
  assert.throws(() => assertReplayConfiguration({ ...current, engineVersion: past.engineVersion }, config));
  assert.throws(() => createRunManifest(config, "U0001", { mode: "cognitive", cognitionId: "a" }), /logical/);
  assert.throws(() => createRunManifest({ ...config, randomization: "v3" }, "U0001"), /randomization/);
  delete config.taskStream.realizationSeed;
  assert.throws(() => createRunManifest(config, "U0001"), /realizationSeed/);
});

test("world draws survive arm, treatment, horizon and policy replicate changes", () => {
  const cfg = fixture();
  const streams = (config, id = "U0001") => experimentStreams(createRunManifest(config, id), config);
  const base = streams(cfg);
  const peers = [
    streams(cfg, "U0002"), streams({ ...cfg, seed: "another-policy-replicate" }),
  ];
  for (const peer of peers) {
    assert.notDeepEqual(peer.policy.checkpoint(), base.policy.checkpoint());
    for (let i = 0; i < 200; i++) peer.policy.nextInt(200);
    assert.deepEqual(peer.pressure.fork(300).checkpoint(), base.pressure.fork(300).checkpoint());
    assert.deepEqual(peer.resolution.fork(100).checkpoint(), base.resolution.fork(100).checkpoint());
  }
  const longer = streams({ ...cfg, ticks: 600 });
  assert.deepEqual(longer.policy.checkpoint(), base.policy.checkpoint());
  assert.deepEqual(longer.pressure.checkpoint(), base.pressure.checkpoint());
  const other = structuredClone(cfg);
  other.taskStream.realizationSeed = "another-world";
  assert.notDeepEqual(streams(other).pressure.checkpoint(), base.pressure.checkpoint());
  assert.deepEqual(streams(other).policy.checkpoint(), base.policy.checkpoint());
});

test("omitting actions cannot reverse priority between any surviving slots", () => {
  const config = fixture();
  const { resolution } = experimentStreams(createRunManifest(config, "U0001"), config);
  const batch = Array.from({ length: 16 }, (_, i) => ({
    actorId: "A" + Math.floor(i / 2), localIndex: i % 2, action: { type: "observe" },
  }));
  for (const tick of [1, 50, 300, 575]) {
    const order = resolveOrder(config, resolution, tick, batch);
    assert.deepEqual(order, resolveOrder(config, resolution, tick, [...batch].reverse()));
    for (const removed of batch) {
      const keep = (slot) => slot !== removed;
      assert.deepEqual(resolveOrder(config, resolution, tick, batch.filter(keep)), order.filter(keep));
    }
  }
});

test("the five arms match task admissions and actual retirement events under replay", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anu-paired-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = fixture();
  config.pressures.find((p) => p.type === "retire_agent_fraction").tick = 4;
  const configPath = join(root, "input.json");
  await writeFile(configPath, JSON.stringify(config));
  const messages = [];
  const stream = { write: (s) => messages.push(s) };
  const io = { stdout: stream, stderr: stream };
  const args = ["baselines", "--config", configPath, "--data-dir", root];
  assert.equal(await runLabCli(args, io), 0, messages.join(""));
  const { comparison } = JSON.parse(messages.join(""));
  assert.equal(comparison.design, "paired-v2");
  assert.deepEqual(comparison.arms.map(({ arm }) => arm), [..."ACDEF"]);
  const fromEvents = [];
  for (const arm of comparison.arms) {
    const directory = join(root, "genesis-1", arm.universeId, arm.runId);
    const log = await readFile(join(directory, "events.jsonl"), "utf8");
    const events = log.trim().split("\n").map((line) => JSON.parse(line));
    const retired = events.filter((e) => e.type === "agent.retired").map((e) => ({ id: e.actorId, tick: e.tick }));
    assert.equal(retired.length, 1);
    assert.equal(retired[0].tick, 4);
    const tasks = events.filter((e) => e.type === "task.created").map((e) => {
      const { id, createdTick, deadlineTick, family, input } = e.data.task;
      return { id, createdTick, deadlineTick, family, input };
    });
    assert.equal(tasks.length, config.ticks);
    assert.deepEqual(arm.exposure, { tasksHash: hashValue(tasks), retired });
    fromEvents.push({ tasks, retired });
    const evidence = await EvidenceStore.openExisting(root, "genesis-1", arm.universeId, arm.runId);
    const attestation = await verifyRunEvidenceAttestationLocalConsistency(evidence);
    assert.equal(attestation.evidence.eventHash, arm.finalEventHash);
    assert.equal(attestation.evidence.stateHash, arm.finalStateHash);
  }
  for (const exposure of fromEvents) assert.deepEqual(exposure, fromEvents[0]);
  const bad = structuredClone(comparison.arms);
  bad[0].exposure.tasksHash = hashValue([]);
  assert.throws(() => assertMatchedExposures(bad), /admissions/);
  bad[0].exposure = { ...bad[1].exposure, retired: [] };
  assert.throws(() => assertMatchedExposures(bad), /retirements/);
  assert.throws(() => assertMatchedExposures([]));
  for (const design of ["legacy-v1", "invented"]) {
    assert.notEqual(await runLabCli([...args, "--design", design], io), 0);
  }
});
