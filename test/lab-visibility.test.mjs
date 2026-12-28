import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULT_GENESIS_CONFIG, LabEventRecorder, LogicalUniverse, ReplayEngine, assertNoOracleLeak,
  createLogicalPolicyById, createRunManifest, hashValue,
} from "../dist/lab/index.js";
import { witnessOrder } from "../dist/lab/queue-policy.js";
import { analyse, decision, pairedInterval } from "../experiments/genesis-1/visibility-analysis.mjs";
import { panel, seeds } from "../experiments/genesis-1/visibility-panel.mjs";
import { seeds as pilotSeeds } from "../experiments/genesis-1/paired-analysis.mjs";

test("the frozen panel has six distinct, matched cells on each of 30 fresh seeds", () => {
  assert.equal(new Set(seeds).size, 30);
  assert.ok(!seeds.some((seed) => pilotSeeds.includes(seed)));
  assert.equal(new Set(panel.map(({ manifest }) => manifest.runId)).size, 180);
  for (const seed of seeds) {
    const cells = panel.filter((cell) => cell.seed === seed);
    assert.equal(new Set(cells.map(({ manifest }) => manifest.configHash)).size, 1);
    assert.equal(new Set(cells.map(({ manifest }) => manifest.policyId)).size, 6);
    const { config } = cells[0];
    assert.equal(config.agents, 16);
    assert.equal(config.ticks, 600);
    assert.equal(config.taskStream.realizationSeed, seed);
  }
  const policyId = panel[0].manifest.policyId;
  assert.throws(() => createRunManifest(DEFAULT_GENESIS_CONFIG, "U0001", { policyId }), /paired-v2/);
  assert.throws(() => analyse([]), /Incomplete panel/);
});

async function setup(t, name, policyId, ticks = 18) {
  const directory = await mkdtemp(join(tmpdir(), "anu-visibility-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = structuredClone(panel[0].config);
  config.seed = config.taskStream.realizationSeed = "visibility-test";
  config.ticks = ticks;
  config.metricEvery = 2;
  config.taskStream.tasksPerTick = 8;
  config.pressures.find((p) => p.type === "retire_agent_fraction").tick = 8;
  const manifest = createRunManifest(config, "U0001", { policyId });
  const file = join(directory, name + ".jsonl");
  const recorder = await LabEventRecorder.open(file, manifest);
  const policy = createLogicalPolicyById(policyId);
  const universe = new LogicalUniverse(manifest, config, recorder, { policy });
  return { manifest, config, file, recorder, universe };
}

test("a paid referral is the only way to expand the private queue, including across retirements", async (t) => {
  for (const mode of ["partial", "full"]) {
    const { manifest, config, recorder, universe } = await setup(t, mode, "queue-peer-" + mode + "-v1");
    const initial = new Map();
    const seen = new Set();
    await recorder.withAppendSession(async () => {
      for (let tick = 1; tick <= config.ticks; tick++) {
        const state = await universe.tick();
        const views = universe.lastObservations();
        const active = views.map((view) => view.agentId);
        assert.equal(active.length, tick < 8 ? 16 : 13);
        for (const task of Object.values(state.tasks).filter((task) => task.createdTick === tick)) {
          const order = witnessOrder(config.seed, task.id, active);
          const witnesses = views.filter((v) => v.tasks.some((q) => q.id === task.id)).map((v) => v.agentId);
          assert.deepEqual(witnesses, mode === "full" ? active : order.slice(0, 4).sort());
          initial.set(task.id, witnesses);
        }
        for (const view of views) {
          assertNoOracleLeak(view);
          assert.deepEqual(view.submissions, []);
          for (const task of view.tasks) {
            if (initial.get(task.id).includes(view.agentId)) continue;
            assert.ok(view.inbox.some((m) => m.deliveredTick < tick && m.payload.taskId === task.id));
            seen.add(task.id);
          }
        }
      }
      await universe.run();
    });
    const replay = ReplayEngine.replay(recorder.events(), manifest, config);
    assert.equal(replay.stateHash, hashValue(universe.state()));
    const sent = Object.values(replay.state.messages);
    if (mode === "full") assert.equal(sent.length, 0);
    else {
      assert.ok(seen.size > 0);
      for (const m of sent) {
        assert.equal(m.payload.kind, "referral");
        assert.ok(initial.get(m.payload.taskId).includes(m.senderId));
        assert.ok(!initial.get(m.payload.taskId).includes(m.recipientId));
      }
      for (const id of initial.keys()) assert.ok(sent.filter((m) => m.payload.taskId === id).length <= 4);
    }
  }
});

test("the dispatcher can only assign reported jobs, even under full visibility", async (t) => {
  const { manifest, config, recorder, universe } = await setup(t, "central", "queue-central-full-v1");
  const state = await recorder.withAppendSession(() => universe.run());
  const reports = new Map(), assignments = new Map();
  for (const m of Object.values(state.messages)) {
    const { taskId, kind } = m.payload;
    if (kind === "report") {
      assert.ok(!reports.has(taskId));
      reports.set(taskId, m);
    } else {
      assert.equal(kind, "assignment");
      const report = reports.get(taskId);
      assert.equal(m.senderId, report.recipientId);
      assert.equal(m.sentTick, report.deliveredTick + 1);
      assignments.set(taskId, m);
    }
  }
  assert.equal(reports.size, Object.keys(state.tasks).length);
  assert.ok(assignments.size > 0);
  for (const e of recorder.events().filter((e) => e.type === "task.claimed")) {
    const m = assignments.get(e.data.taskId) ?? reports.get(e.data.taskId);
    assert.equal(e.actorId, m.recipientId);
    assert.ok(e.tick > m.deliveredTick);
  }
  assert.equal(ReplayEngine.replay(recorder.events(), manifest, config).stateHash, hashValue(state));
});

test("a pinned event fd emits identical evidence and fails closed on path replacement", async (t) => {
  const id = "queue-independent-partial-v1";
  const left = await setup(t, "ordinary", id, 2);
  const right = await setup(t, "pinned", id, 2);
  await left.universe.run();
  await right.recorder.withAppendSession(() => right.universe.run());
  assert.deepEqual(await readFile(left.file), await readFile(right.file));
  const before = await readFile(right.file);
  await assert.rejects(right.recorder.withAppendSession(async () => {
    await rename(right.file, right.file + ".old");
    await writeFile(right.file, before);
  }), /replaced/);
});

test("the decision uses strict seed wins, a positive bound, aggregate cost and dispatch dominance", () => {
  const ok = { wins: 20, percentile95PP: [0.01, 1], extraAccepted: 5, extraMessages: 50, centralDominates: false };
  assert.equal(decision(ok).recommendPeer, true);
  for (const patch of [{ wins: 19 }, { percentile95PP: [0, 1] }, { extraMessages: 51 },
    { extraAccepted: 0, extraMessages: 0 }, { centralDominates: true }]) {
    assert.equal(decision({ ...ok, ...patch }).recommendPeer, false);
  }
  assert.throws(() => pairedInterval([1, 2]));
  const fixed = pairedInterval(Array(30).fill(-3));
  assert.deepEqual(fixed.percentile95PP, [fixed.meanDifferencePP, fixed.meanDifferencePP]);
  assert.equal(fixed.meanDifferencePP, -300 / 1203);
  assert.equal(fixed.resamples, 100_000);
});
