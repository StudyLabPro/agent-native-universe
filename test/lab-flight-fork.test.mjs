import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FLIGHT_POLICY_IDS, LabEventRecorder, LogicalUniverse, ReplayEngine, createLogicalPolicyById,
  createRunManifest, DEFAULT_GENESIS_CONFIG,
} from "../dist/lab/index.js";
import { chooseFlight, clearanceSquared, closestSample } from "../dist/lab/flight.js";
import { cell } from "../experiments/flight-fork/scenes.mjs";

const profiles = [0, 920_000, -990_000].map((y) => Array.from({ length: 241 }, (_, i) => (
  [(i - 120) * 20000, y, 0]
)).flat());
const scenes = [[0, 0, 0], [0, 0, 1000]];

test("the flight observer measures every time sample with deterministic ties and inclusive boundaries", () => {
  assert.deepEqual(closestSample(profiles[0], [0, 0, 850]), { index: 120, distance2: clearanceSquared });
  assert.equal(chooseFlight([clearanceSquared, 3e12, 4e12]), 0);
  assert.equal(chooseFlight([0, clearanceSquared, clearanceSquared]), 1);
  assert.equal(chooseFlight([0, -1, clearanceSquared - 1]), -1);
  const id = FLIGHT_POLICY_IDS[0];
  assert.throws(() => createRunManifest(DEFAULT_GENESIS_CONFIG, "U0001", { policyId: id }), /require each other/);
  assert.throws(() => cell("fixture", profiles, scenes, 4, id), /Invalid flight schedule/);
  assert.throws(() => cell("fixture", profiles.slice(0, 2), scenes, 2, id), /Invalid flight grid/);
  const { config } = cell("fixture", profiles, scenes, 2, id);
  assert.throws(() => createRunManifest(config, "U0001"), /require each other/);
});

test("paid branches share an arrival snapshot, expire on the real deadline and replay exactly", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anu-fork-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const deadline of [2, 3]) {
    for (const policyId of FLIGHT_POLICY_IDS) {
      const { config, manifest } = cell("fixture", profiles, scenes, deadline, policyId);
      const file = join(root, manifest.runId + ".jsonl");
      const recorder = await LabEventRecorder.open(file, manifest);
      const universe = new LogicalUniverse(manifest, config, recorder, { policy: createLogicalPolicyById(policyId) });
      await recorder.withAppendSession(async () => {
        await universe.tick();
        await universe.tick();
        for (const observation of universe.lastObservations()) {
          assert.deepEqual(observation.tasks[0].input, { shift: [0, 0, 0] });
          assert.equal(observation.tasks[0].deadlineTick, 2 + deadline);
          assert.deepEqual(observation.flightProfiles, profiles);
        }
        await universe.run();
      });
      const { state } = await ReplayEngine.replayFile(file, manifest, config);
      const local = policyId === "flight-local-v1";
      const required = policyId === "flight-request-v1" && deadline === 2;
      const proactive = policyId === "flight-adaptive-v1" && deadline === 2;
      const distributed = ["flight-request-v1", "flight-adaptive-v1"].includes(policyId);
      if (policyId === "flight-matched-v1") assert.equal(state.agents.N0001.actionCounts.store, 4);
      assert.ok(Object.values(state.agents).every((a) => !a.violations));
      assert.equal(Object.values(state.messages).length, distributed ? 4 : 0);
      const [first, second] = Object.values(state.tasks);
      assert.equal(first.status, required ? "expired" : "completed");
      assert.equal(second.completedTick, 5);
      const answer = Object.values(state.submissions).find((s) => s.taskId === first.id);
      if (required) {
        assert.equal(answer, undefined);
        assert.equal(recorder.events().filter((e) => e.type === "task.expired")[0].tick, 5);
      } else {
        assert.equal(answer.result, local ? 1 : 2);
        assert.equal(answer.accepted, !local);
        assert.equal(answer.latencyTicks, distributed && !proactive ? 3 : 2);
      }
    }
  }
});
