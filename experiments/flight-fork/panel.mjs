import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import {
  PRIMARY_FLIGHT_POLICY_IDS, EvidenceStore, NeutralPolicy, createLogicalPolicyById,
  createRunEvidenceAttestation, runGenesis, verifyCompletedRunEvidence, hashValue,
} from "../../dist/lab/index.js";
import { closestSample, chooseFlight } from "../../dist/lab/flight.js";
import { cell, loadFlight, refined, revision, sampleMotion, seeds, shifts, sourceDigest } from "./scenes.mjs";

const encode = (choice) => choice === -1 ? "-" : String(choice);

export async function runCell(spec, root, mode) {
  const { manifest, config } = spec;
  const { universeId, experimentId, runId, policyId, configHash } = manifest;
  if (mode === "run") {
    await runGenesis({ runsRoot: root, config, universeId, policy: createLogicalPolicyById(policyId) });
  }
  const store = await EvidenceStore.openExisting(root, experimentId, universeId, runId);
  const evidence = await verifyCompletedRunEvidence(store);
  assert.deepEqual(evidence.manifest, manifest);
  assert.deepEqual(evidence.config, config);
  const { metrics, summary, replay } = evidence;
  const attestation = createRunEvidenceAttestation(manifest, config, summary, metrics);
  assert.deepEqual(await store.readFinalAttestation(), attestation);
  const { agents, messages, tasks, submissions, links, resourceSpent } = replay.state;
  const roster = Object.keys(agents).sort();
  assert.equal(Object.keys(links).length, 2);
  assert.ok(roster.every((id) => agents[id].active && !agents[id].violations));
  const receipts = Object.values(messages);
  assert.ok(receipts.every((m) => m.sentTick === m.deliveredTick && m.linkUsedEventId && tasks[m.payload.taskId]));
  const count = (key) => roster.reduce((n, id) => n + (agents[id].actionCounts[key] ?? 0), 0);
  assert.equal(count("send"), receipts.length);
  const results = new Map(Object.values(submissions).map((s) => [s.taskId, s]));
  const { profiles, scenes } = config.taskStream.flight;
  const work = Object.values(tasks).sort((a, b) => a.createdTick - b.createdTick);
  assert.equal(work.length, scenes.length);
  let tested = "", choices = "", ages = "", computed = 0;
  for (const [i, task] of work.entries()) {
    assert.deepEqual(task.input, { shift: scenes[i] });
    assert.equal(task.createdTick, i + 2);
    assert.equal(task.deadlineTick, task.createdTick + config.taskStream.deadlineTicks);
    let mask = 0;
    for (const [branch, profile] of profiles.entries()) {
      const key = "flight:" + task.id + ":" + branch;
      const scorers = roster.filter((actor) => Object.hasOwn(agents[actor].memory, key));
      if (!scorers.length) continue;
      assert.equal(scorers.length, 1);
      const actor = scorers[0];
      const info = agents[actor].memory[key];
      assert.deepEqual(info, { taskId: task.id, branch, ...closestSample(profile, scenes[i]) });
      if (actor !== roster[0]) {
        assert.equal(actor, roster[branch]);
        const reply = receipts.filter((m) => m.senderId === actor && m.payload.taskId === task.id);
        assert.equal(reply.length, 1);
        assert.equal(reply[0].recipientId, roster[0]);
        assert.deepEqual(reply[0].payload, { kind: "score", taskId: task.id, branch, distance2: info.distance2 });
      }
      mask |= 1 << branch;
      computed++;
    }
    assert.ok(mask & 1);
    tested += String(mask);
    const answer = results.get(task.id);
    const stored = agents[roster[0]].memory[NeutralPolicy.resultMemoryKey(task.id)];
    assert.ok(Number.isInteger(stored));
    if (task.status === "expired") {
      assert.equal(answer, undefined);
      choices += "x";
      ages += "x";
    } else {
      assert.equal(task.status, "completed");
      assert.equal(answer.agentId, roster[0]);
      assert.equal(answer.result, stored);
      assert.equal(answer.accepted, answer.result === chooseFlight(profiles.map((p) => closestSample(p, scenes[i]).distance2)));
      assert.equal(answer.submittedTick, task.completedTick);
      assert.ok(task.completedTick <= task.deadlineTick);
      choices += encode(answer.result);
      ages += String(answer.latencyTicks);
    }
  }
  assert.equal(count("reason"), computed);
  assert.equal(count("store"), computed);
  assert.equal(count("execute"), scenes.length);
  assert.equal(count("submit"), results.size);
  assert.equal(summary.latestMetrics.tasksCompleted, results.size);
  assert.equal(resourceSpent.credits, 6 + scenes.length * 4 + results.size + computed * 3 + receipts.length);
  return {
    policy: policyId.split("-")[1], choices, ages, tested, messages: receipts.length,
    credits: resourceSpent.credits, events: summary.events, tasksHash: summary.exposure.tasksHash,
    runId, configHash, finalEventHash: summary.finalEventHash, commitment: attestation.commitment,
  };
}

async function run(repo, root, mode) {
  assert.ok(mode === "verify" || mode === "run", "Usage: panel.mjs ECO_REPO RUN_ROOT run|verify");
  const portal = await loadFlight(repo);
  const worlds = [];
  for (const deadline of [2, 3]) {
    const profiles = sampleMotion(portal, deadline);
    for (const seed of seeds) {
      const scenes = shifts(seed);
      const runs = await Promise.all(PRIMARY_FLIGHT_POLICY_IDS.map((id) => runCell(cell(seed, profiles, scenes, deadline, id), root, mode)));
      assert.equal(new Set(runs.map((r) => r.tasksHash)).size, 1);
      assert.equal(new Set(runs.map((r) => r.configHash)).size, 1);
      const grid = scenes.map((s) => profiles.map((p) => closestSample(p, s).distance2));
      const control = scenes.map((s) => refined(portal, deadline, s));
      worlds.push({
        seed, deadline, motionHash: hashValue(profiles), scenes, grid,
        reference: grid.map((g) => encode(chooseFlight(g))).join(""),
        refined: control.map((r) => encode(r.best)).join(""),
        refinedMicrometres: control.map(({ gaps }) => gaps.map((g) => Math.round(g * 1e6))),
        runs,
      });
      console.error(worlds.length * 4, "/ 160 replayed", deadline, seed);
    }
  }
  console.log(JSON.stringify({ revision, sourceDigest, worlds }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await run(...process.argv.slice(2));
}
