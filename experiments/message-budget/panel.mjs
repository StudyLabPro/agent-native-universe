/** Fixed stream, real task deadlines and paid two-way traffic. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { QUERY_BUDGETS, createRunManifest } from "../../dist/lab/index.js";
import { cell, readCell, replayCell, readPanel } from "../neighbor-query/panel.mjs";

export const caps = [160, 64, 32, 16, 8, 0, "deadline"];
const encode = (v) => v === -1 ? "-" : String(v);

export async function readBudget(root, lib, deadline, arm, mode) {
  const policyId = typeof arm === "string" ? "query-" + arm + "-v1" : "query-budget-" + arm + "-v1";
  const cap = QUERY_BUDGETS[policyId];
  const { config } = cell(lib, 1);
  if (Array.isArray(deadline)) config.taskStream.recognition.deadlines = deadline;
  else config.taskStream.deadlineTicks = deadline;
  const manifest = createRunManifest(config, "U0002", { policyId });
  const { state, attestation, summary } = await replayCell(root, { config, manifest }, mode);
  const roster = Object.keys(state.agents).sort();
  assert.equal(roster.length, 4);
  assert.ok(roster.every((id) => state.agents[id].active && state.agents[id].violations === 0));
  assert.equal(Object.keys(state.links).length, 3);
  assert.deepEqual(summary.exposure.retired, []);
  const tasks = Object.values(state.tasks).sort((a, b) => a.createdTick - b.createdTick);
  const answers = Object.values(state.submissions);
  const traffic = Object.values(state.messages);
  assert.equal(tasks.length, 80);
  assert.ok(traffic.length <= cap);
  assert.equal(roster.reduce((n, id) => n + (state.agents[id].actionCounts.send ?? 0), 0), traffic.length);
  let predictions = "", choices = "", expired = 0;
  for (const [i, task] of tasks.entries()) {
    assert.equal(task.createdTick, 2 + i);
    const allowed = Array.isArray(deadline) ? deadline[i] : deadline;
    assert.equal(task.deadlineTick, task.createdTick + allowed);
    const sends = traffic.filter((m) => m.payload.taskId === task.id).sort((a, b) => a.sentTick - b.sentTick);
    if (sends.length) {
      assert.equal(sends.length, 2);
      const [request, reply] = sends;
      assert.ok(sends.every((m) => m.linkUsedEventId && m.sentTick === m.deliveredTick));
      assert.equal(request.sentTick, task.createdTick);
      assert.equal(reply.sentTick, task.createdTick + 1);
      assert.equal(request.senderId, roster[0]);
      assert.equal(reply.senderId, request.recipientId);
      assert.equal(reply.recipientId, roster[0]);
      choices += String(roster.indexOf(request.recipientId) - 1);
    } else choices += "-";
    const submission = answers.find((s) => s.taskId === task.id);
    if (sends.length && allowed === 2) {
      assert.equal(task.status, "expired");
      assert.equal(submission, undefined);
      predictions += "x";
      expired++;
    } else {
      assert.equal(task.status, "completed");
      assert.equal(submission.agentId, roster[0]);
      assert.equal(submission.accepted, submission.result === lib.samples[i].label);
      assert.equal(submission.submittedTick, task.completedTick);
      assert.equal(task.completedTick, task.createdTick + (sends.length ? 3 : 2));
      predictions += encode(submission.result);
    }
  }
  assert.equal(answers.length, 80 - expired);
  assert.equal(summary.latestMetrics.tasksCompleted, answers.length);
  const { credits, bandwidthBytes: bytes } = state.resourceSpent;
  assert.equal(credits, 409 + traffic.length - expired);
  assert.equal(bytes, 25_984 + 256 * (traffic.length - expired));
  return {
    library: lib.library, deadline, arm, labels: lib.samples.map((s) => encode(s.label)).join(""),
    choices, predictions, messages: traffic.length, credits, bytes, expired,
    runId: manifest.runId, tasksHash: summary.exposure.tasksHash, configHash: manifest.configHash,
    events: summary.events, finalEventHash: summary.finalEventHash, commitment: attestation.commitment,
  };
}

async function run(path, root, mode) {
  assert.ok(mode === "run" || mode === "verify", "Usage: panel.mjs PANEL.json RUNS_ROOT run|verify");
  const { libraries } = await readPanel(path);
  const old = JSON.parse(await readFile(new URL("../neighbor-query/report.json", import.meta.url)));
  const rows = [];
  for (const lib of libraries.filter((l) => l.library >= 30)) {
    const controls = await Promise.all([0, 1, 2].map((arm) => readCell(root, lib, arm, mode)));
    assert.deepEqual(controls, old.rows.filter((r) => r.library === lib.library));
    rows.push(...controls);
    for (const deadline of [3, 2]) {
      const cells = await Promise.all(caps.map((arm) => readBudget(root, lib, deadline, arm, mode)));
      assert.equal(new Set(cells.map((r) => r.tasksHash)).size, 1);
      assert.equal(new Set(cells.map((r) => r.configHash)).size, 1);
      if (deadline === 3) {
        assert.equal(cells[0].tasksHash, controls[0].tasksHash);
        assert.equal(cells[0].configHash, controls[0].configHash);
      }
      rows.push(...cells);
    }
    console.error(rows.length, "/ 340 replayed", lib.library);
  }
  assert.equal(rows.length, 340);
  assert.equal(new Set(rows.map((r) => r.runId)).size, 340);
  console.log(JSON.stringify(rows));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await run(...process.argv.slice(2));
