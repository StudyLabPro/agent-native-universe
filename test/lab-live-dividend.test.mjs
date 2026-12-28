/**
 * Live-only collaboration dividend (design: make the graph individually pay).
 *
 * What is proven here: when an agent completes an accepted task while a peer is
 * linked to it, the peer earns a `link-dividend` transfer from the treasury —
 * AND the whole chain still passes the protocol verifier. That second half is
 * the point: world.ts emits the dividend and the verifier regenerates it from
 * the same shared function, so a desync would fail `verifyLiveChain` here
 * rather than silently in production. No provider, no network, no clock.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PPM } from "../dist/lab/types.js";
import { externalTaskId } from "../dist/lab/epoch-rules.js";
import { InboxEvaluator } from "../dist/lab/live/evaluator-port.js";
import { RecordedTaskSource } from "../dist/lab/live/task-source.js";
import { runLiveUniverse, verifyLiveChain, openLiveEpochEvidence } from "../dist/lab/live/epoch.js";
import { LIVE_UNIVERSE_ID } from "../dist/lab/live/identity.js";
import { liveTestConfig } from "./live-fixture.mjs";
import { readFile } from "node:fs/promises";

async function tempDir(t, prefix) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function readEvents(dataRoot, runId) {
  const store = openLiveEpochEvidence(dataRoot, LIVE_UNIVERSE_ID, runId);
  const text = await readFile(store.eventsPath, "utf8");
  return text.split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line));
}

/**
 * N0002 is the worker: it claims the external task and submits an answer.
 * N0001 is the peer: on its first turn it connects to N0002 and then idles.
 * Everyone else observes. The link is in place before the task is graded, so
 * the acceptance pays N0001 a dividend.
 */
function dividendCognition(peerId, workerId) {
  const connected = new Set();
  return {
    id: "cognition-live-test-v1:dividend:cb65536",
    cohort: "C",
    async propose(requests) {
      return requests.map((request) => {
        const { agentId, observation, tick } = request;
        let actions = [{ type: "observe" }];
        if (agentId === peerId && !connected.has(agentId)) {
          connected.add(agentId);
          actions = [{ type: "connect", targetId: workerId }];
        } else if (agentId === workerId) {
          const mine = observation.tasks.filter(
            (task) => task.status === "claimed" && task.claimedBy === agentId,
          );
          const external = observation.tasks.find(
            (task) => task.status === "available" && task.family === "external",
          );
          if (mine.length > 0) actions = [{ type: "submit", taskId: mine[0].id, result: { answer: "done" } }];
          else if (external !== undefined) actions = [{ type: "claimTask", taskId: external.id }];
        }
        return {
          tick,
          agentId,
          cohort: "C",
          provider: "scripted",
          model: "scripted-live",
          content: JSON.stringify({ actions }),
          usage: { inputTokens: 4, outputTokens: 4, totalTokens: 8 },
          latencyMs: 1,
          actions,
          tier: "fast",
        };
      });
    },
  };
}

test("a linked peer earns a dividend on an accepted task, and the chain still verifies", async (t) => {
  const root = await tempDir(t, "anu-live-dividend-");
  const config = liveTestConfig();

  const peerId = "N0001";
  const workerId = "N0002";
  const input = { kind: "external", slug: "div", prompt: "p", rubric: "r" };
  const record = { tick: 3, deadlineTick: 40, slug: "div", prompt: "p", rubric: "r" };
  const taskId = externalTaskId(3, 40, input);

  // The verdict that accepts the worker's submission (recorded input, read by
  // the InboxEvaluator before it grades).
  await mkdir(join(root, "verdicts"), { recursive: true });
  await writeFile(
    join(root, "verdicts", "inbox.jsonl"),
    JSON.stringify({ taskId, qualityPpm: PPM, content: "ok", rationale: "accepted" }) + "\n",
    "utf8",
  );

  const [epoch] = await runLiveUniverse({
    dataRoot: root,
    config,
    cognition: dividendCognition(peerId, workerId),
    taskSource: new RecordedTaskSource([record]),
    evaluator: new InboxEvaluator(join(root, "verdicts", "inbox.jsonl")),
    epochs: 1,
  });

  const events = await readEvents(root, epoch.runId);

  // The worker was actually paid for the accepted task (the path is not vacuous).
  const mainReward = events.filter(
    (e) => e.type === "resource.transferred" && e.data?.reason === "accepted-task" && e.data?.toId === workerId,
  );
  assert.ok(mainReward.length > 0, "the worker was rewarded for the accepted task");

  // A link was established before the grading.
  const links = events.filter((e) => e.type === "link.created");
  assert.ok(links.length > 0, "the peer connected to the worker");

  // The linked peer earned a dividend.
  const dividends = events.filter(
    (e) => e.type === "resource.transferred" && e.data?.reason === "link-dividend" && e.data?.toId === peerId,
  );
  assert.ok(dividends.length > 0, "the linked peer earned a link-dividend");

  // The whole chain regenerates: world.ts emission == verifier regeneration.
  const audit = await verifyLiveChain({ dataRoot: root });
  assert.equal(audit.epochs.length, 1, "the audited chain has exactly the one epoch");
});
