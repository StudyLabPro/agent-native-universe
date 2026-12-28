import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_GENESIS_CONFIG, QUERY_POLICY_IDS, createRunManifest, createLogicalPolicyById,
  LabEventRecorder, LogicalUniverse, ReplayEngine, assertNoOracleLeak,
} from "../dist/lab/index.js";
import { queryPlan, rankTemplates } from "../dist/lab/neighbor-query.js";

function fixture() {
  const config = structuredClone(DEFAULT_GENESIS_CONFIG);
  config.agents = 4;
  config.randomization = "paired-v2";
  config.ticks = 8;
  const blocks = [1, 2, 3].map((i) => (0xffffffffn << BigInt(i * 32)).toString(16).padStart(32, "0"));
  const mask = "ffffffff".padStart(32, "0");
  const templates = Array.from({ length: 8 }, (_, i) => (
    (0xffffn << BigInt(4 + i)).toString(16).padStart(8, "0").repeat(4)
  ));
  templates[0] = "0000ffff".repeat(4);
  const disputed = { mask, blocks, cue: "0000ffff".repeat(3) + "0003fffc" };
  config.taskStream = {
    tasksPerTick: 1, families: ["memory_recall"], realizationSeed: "query-test",
    deadlineTicks: 3, maxBacklog: 16,
    recognition: {
      templates, samples: [
        { ...disputed, label: 0 }, { ...disputed, label: -1 }, { ...disputed, cue: templates[0], label: 0 },
      ],
    },
  };
  return config;
}

test("recognition panels bind policies, finite schedules, hidden labels and disjoint sensor masks", () => {
  const cfg = fixture();
  const manifest = () => createRunManifest(cfg, "U0001", { policyId: "query-targeted-v1" });
  assert.throws(() => createRunManifest(cfg, "U0001"), /require each other/);
  assert.throws(() => createRunManifest(DEFAULT_GENESIS_CONFIG, "U0001", { policyId: "query-targeted-v1" }), /require each other/);
  const first = manifest();
  const sample = cfg.taskStream.recognition.samples[0];
  sample.label = -1;
  assert.notEqual(manifest().runId, first.runId);
  sample.label = 8;
  assert.throws(manifest, /recognition sample/);
  sample.label = 0;
  sample.blocks[0] = sample.mask;
  assert.throws(manifest, /recognition sample/);
  cfg.ticks = 105;
  assert.throws(manifest, /recognition schedule/);
});

test("targeting uses only the two leading visible templates and the public ownership map", () => {
  const { templates, samples } = fixture().taskStream.recognition;
  const { mask, blocks } = samples[0];
  assert.equal(rankTemplates(templates, 0xffffffffn, 0n)[0].label, 0);
  templates[1] = "ffff00000000ffff0000ffff0001fffe";
  const plan = queryPlan({ templates, mask, blocks, observed: "0003fffc" });
  assert.equal(plan.target, 2);
  assert.equal(plan.disputed, true);
});

test("the reply travels through a paid link, changing both good and bad decisions in verified traces", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anu-query-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const policyId of QUERY_POLICY_IDS) {
    const cfg = fixture();
    const manifest = createRunManifest(cfg, "U0001", { policyId });
    const file = join(root, policyId + ".jsonl");
    const recorder = await LabEventRecorder.open(file, manifest);
    const world = new LogicalUniverse(manifest, cfg, recorder, { policy: createLogicalPolicyById(policyId) });
    const asks = policyId !== "query-independent-v1";
    await recorder.withAppendSession(async () => {
      for (let tick = 1; tick <= cfg.ticks; tick++) {
        await world.tick();
        const [reader, ...peers] = world.lastObservations();
        assert.equal(reader.readings, undefined);
        assert.deepEqual(reader.submissions, []);
        for (const view of [reader, ...peers]) assertNoOracleLeak(view);
        const readings = peers.flatMap((v) => v.readings);
        assert.equal(readings.length, asks && [3, 4].includes(tick) ? 1 : 0);
        if (tick === 2) {
          const { input } = reader.tasks[0];
          assert.deepEqual(Object.keys(input).sort(), ["blocks", "mask", "observed", "templates"]);
          assert.equal(input.observed, "0003fffc".padStart(32, "0"));
          assert.equal(reader.inbox.length, 0);
        }
        if (tick === 3) assert.equal(reader.inbox.length, 0);
        if (tick === 4 && asks) assert.match(reader.inbox[0].payload.values, /^[01]{32}$/);
      }
      await world.run();
    });
    const { state } = await ReplayEngine.replayFile(file, manifest, cfg);
    assert.equal(Object.keys(state.links).length, 3);
    assert.equal(Object.keys(state.messages).length, asks ? 4 : 0);
    assert.equal(Object.values(state.agents).reduce((n, a) => n + (a.actionCounts.send ?? 0), 0), asks ? 4 : 0);
    assert.ok(Object.values(state.agents).every((a) => !a.violations));
    const answers = Object.values(state.submissions).sort((a, b) => a.taskId.localeCompare(b.taskId));
    assert.deepEqual(answers.map((s) => s.accepted), [asks, !asks, true]);
    assert.deepEqual(answers.map((s) => s.latencyTicks), asks ? [3, 3, 2] : [2, 2, 2]);
  }
});

test("only cap-aware policies admit two-tick schedules and distinct caps bind distinct runs", () => {
  const cfg = fixture();
  const bound = (policyId) => createRunManifest(cfg, "U0002", { policyId });
  cfg.taskStream.deadlineTicks = 2;
  assert.throws(() => bound("query-targeted-v1"), /three ticks/);
  assert.notEqual(bound("query-budget-8-v1").runId, bound("query-budget-16-v1").runId);
  assert.throws(() => createLogicalPolicyById("query-budget-7-v1"), /Unknown/);
  cfg.taskStream.deadlineTicks = 1;
  assert.throws(() => bound("query-budget-8-v1"), /recognition schedule/);
});

test("recognition deadlines bind every cue in order and cannot change original policies", () => {
  const cfg = fixture();
  const schedule = cfg.taskStream.recognition;
  const id = (policyId = "query-deadline-32-v1") => createRunManifest(cfg, "U0002", { policyId }).runId;
  const original = id();
  for (const times of [[2, 3], [3, 2, 2, 2], [1, 2, 3], [3, 1.5, 3], "323", [3, , 3]]) {
    schedule.deadlines = times;
    assert.throws(() => id(), /recognition deadlines/);
  }
  schedule.deadlines = [2, 3, 3];
  assert.throws(() => id("query-targeted-v1"), /three ticks/);
  const mixed = id();
  assert.notEqual(mixed, original);
  assert.notEqual(mixed, id("query-budget-32-v1"));
  schedule.deadlines.reverse();
  assert.notEqual(id(), mixed);
});

test("urgent cues leave 16 paid round trips available to later disputes under deadline gating", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anu-mixed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cfg = fixture(), panel = cfg.taskStream.recognition;
  panel.samples = Array.from({ length: 34 }, () => structuredClone(panel.samples[0]));
  panel.deadlines = panel.samples.map((_, i) => 2 + i % 2);
  cfg.ticks = 39;
  for (const policyId of ["query-budget-32-v1", "query-deadline-32-v1", "query-budget-0-v1"]) {
    const manifest = createRunManifest(cfg, "U0002", { policyId });
    const file = join(root, manifest.runId + ".jsonl");
    const recorder = await LabEventRecorder.open(file, manifest);
    const world = new LogicalUniverse(manifest, cfg, recorder, { policy: createLogicalPolicyById(policyId) });
    await recorder.withAppendSession(() => world.run());
    const { state } = await ReplayEngine.replayFile(file, manifest, cfg);
    const tasks = Object.values(state.tasks).sort((a, b) => a.createdTick - b.createdTick);
    assert.equal(tasks.length, 34);
    for (const [i, task] of tasks.entries()) {
      const asked = policyId === "query-deadline-32-v1" ? i % 2 && i < 32 : policyId === "query-budget-32-v1" && i < 16;
      assert.equal(task.deadlineTick - task.createdTick, panel.deadlines[i]);
      const sends = Object.values(state.messages).filter((m) => m.payload.taskId === task.id);
      assert.equal(sends.length, asked ? 2 : 0);
      if (asked && !(i % 2)) assert.equal(task.status, "expired");
      else assert.equal(task.completedTick - task.createdTick, asked ? 3 : 2);
    }
    assert.ok(Object.values(state.agents).every((a) => !a.violations));
  }
});

test("last funded reply can overlap an unfunded cue and an urgent query really expires", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "anu-message-budget-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [policyId, deadlineTicks, requests, expired] of [
    ["query-budget-8-v1", 3, 4, 0],
    ["query-budget-8-v1", 2, 4, 4],
    ["query-budget-0-v1", 3, 0, 0],
    ["query-deadline-v1", 2, 0, 0],
    ["query-deadline-v1", 3, 7, 0],
  ]) {
    const cfg = fixture();
    const stream = cfg.taskStream;
    stream.recognition.samples = Array.from({ length: 7 }, () => structuredClone(stream.recognition.samples[0]));
    stream.deadlineTicks = deadlineTicks;
    cfg.ticks = 12;
    const manifest = createRunManifest(cfg, "U0001", { policyId });
    const file = join(root, manifest.runId + ".jsonl");
    const recorder = await LabEventRecorder.open(file, manifest);
    const world = new LogicalUniverse(manifest, cfg, recorder, { policy: createLogicalPolicyById(policyId) });
    await recorder.withAppendSession(() => world.run());
    const { state } = await ReplayEngine.replayFile(file, manifest, cfg);
    assert.ok(Object.values(state.agents).every((a) => !a.violations));
    assert.equal(Object.keys(state.messages).length, 2 * requests);
    assert.equal(Object.keys(state.submissions).length, 7 - expired);
    const tasks = Object.values(state.tasks).sort((a, b) => a.createdTick - b.createdTick);
    assert.equal(tasks.length, 7);
    for (const [i, task] of tasks.entries()) {
      if (i < expired) assert.equal(task.status, "expired");
      else assert.equal(task.completedTick - task.createdTick, i < requests ? 3 : 2);
    }
  }
});
