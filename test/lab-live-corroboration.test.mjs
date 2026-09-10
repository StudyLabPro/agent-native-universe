/**
 * Live-only corroborated work (Phase 3: the task that is impossible alone).
 *
 * What is proven here: a corroborated task is completed provisionally with its
 * reward WITHHELD — no `accepted-task` transfer at evaluation — and the reward
 * is released only once a *different* agent independently verifies the answer.
 * At that settlement the payout combines all three collaboration mechanisms:
 * the completer is paid (`corroboration`), and a peer linked to the completer
 * earns the `link-dividend` — here that peer is the very agent that did the
 * verifying, which is the incentive that makes corroboration self-sustaining.
 * AND the whole chain still passes the protocol verifier, because world.ts
 * emits the settlement and its payouts and the verifier regenerates them from
 * the same shared functions. A desync fails `verifyLiveChain` here rather than
 * silently in production. No provider, no network, no clock.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { corroboratedAnswer, corroboratedTaskId } from "../dist/lab/epoch-rules.js";
import { RecordedCorroboratedTaskSource } from "../dist/lab/live/task-source.js";
import { InboxEvaluator } from "../dist/lab/live/evaluator-port.js";
import { runLiveUniverse, verifyLiveChain, openLiveEpochEvidence } from "../dist/lab/live/epoch.js";
import { LIVE_UNIVERSE_ID } from "../dist/lab/live/identity.js";
import { liveTestConfig } from "./live-fixture.mjs";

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
 * N0001 (peer/verifier): first connects to N0002, then — once the worker's
 * corroborated submission is completed and visible — independently recomputes
 * the answer and verifies it (verdict true). N0002 (worker): claims the
 * corroborated task, then submits the computed answer. Everyone else observes.
 */
function corroborationCognition(peerId, workerId) {
  let connected = false;
  let verified = false;
  return {
    id: "cognition-live-test-v1:corroboration:cb65536",
    cohort: "C",
    async propose(requests) {
      return requests.map((request) => {
        const { agentId, observation, tick } = request;
        let actions = [{ type: "observe" }];
        if (agentId === peerId) {
          if (!connected) {
            connected = true;
            actions = [{ type: "connect", targetId: workerId }];
          } else if (!verified) {
            const sub = observation.submissions.find(
              (s) => s.task.family === "corroborated" && s.agentId === workerId && s.task.status === "completed",
            );
            if (sub !== undefined) {
              verified = true;
              actions = [{
                type: "verify",
                submissionId: sub.id,
                computedResult: corroboratedAnswer(sub.task.input),
                verdict: true,
              }];
            }
          }
        } else if (agentId === workerId) {
          const mine = observation.tasks.filter(
            (t) => t.family === "corroborated" && t.status === "claimed" && t.claimedBy === agentId,
          );
          const available = observation.tasks.find(
            (t) => t.family === "corroborated" && t.status === "available",
          );
          if (mine.length > 0) {
            actions = [{ type: "submit", taskId: mine[0].id, result: corroboratedAnswer(mine[0].input) }];
          } else if (available !== undefined) {
            actions = [{ type: "claimTask", taskId: available.id }];
          }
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

test("a corroborated task withholds its reward until a peer verifies it, then pays completer + linked verifier, and the chain verifies", async (t) => {
  const root = await tempDir(t, "anu-live-corroboration-");
  const base = liveTestConfig();
  const config = {
    ...base,
    // Give the reward real magnitude so the 20% link dividend does not floor to
    // zero on every resource (mirrors the referral test's reasoning).
    acceptedTaskReward: { ...base.acceptedTaskReward, credits: 300, llmTokens: 60000 },
  };

  const peerId = "N0001";
  const workerId = "N0002";
  const input = { operation: "add", left: 40, right: 2 };
  const record = { tick: 3, deadlineTick: 40, operation: "add", left: 40, right: 2 };
  const taskId = corroboratedTaskId(3, 40, input);

  const [epoch] = await runLiveUniverse({
    dataRoot: root,
    config,
    cognition: corroborationCognition(peerId, workerId),
    taskSource: new RecordedCorroboratedTaskSource([record]),
    // Corroborated work is peer-graded, but a recorded task source still needs
    // an evaluator port present; it is never consulted for corroborated work.
    evaluator: new InboxEvaluator(join(root, "verdicts", "inbox.jsonl")),
    epochs: 1,
  });

  const events = await readEvents(root, epoch.runId);

  // The worker's submission was completed and provisionally accepted.
  const evaluated = events.filter((e) => e.type === "task.evaluated" && e.data?.taskId === taskId);
  assert.equal(evaluated.length, 1, "the corroborated task was evaluated exactly once");
  assert.equal(evaluated[0].data.accepted, true, "the corroborated submission is provisionally accepted");

  // The reward was WITHHELD at evaluation: no accepted-task transfer for it.
  const acceptedTaskPay = events.filter(
    (e) => e.type === "resource.transferred" && e.data?.reason === "accepted-task" && e.data?.taskId === taskId,
  );
  assert.equal(acceptedTaskPay.length, 0, "a corroborated task pays nothing at evaluation");

  // A peer independently verified it (verdict true), which is the path not vacuous.
  const verifications = events.filter(
    (e) => e.type === "submission.verified" && e.data?.verification?.verifierId === peerId,
  );
  assert.ok(verifications.length > 0, "the peer verified the submission");
  assert.equal(verifications[0].data.verification.verdict, true, "the peer's verdict is true");

  // The settlement fired and released the withheld reward to the completer.
  const settled = events.filter((e) => e.type === "corroboration.settled" && e.data?.taskId === taskId);
  assert.equal(settled.length, 1, "the corroborated task was settled exactly once");
  const corroborationPay = events.filter(
    (e) => e.type === "resource.transferred" && e.data?.reason === "corroboration" && e.data?.toId === workerId,
  );
  assert.ok(corroborationPay.length > 0, "the completer was paid the withheld reward on corroboration");

  // The linked verifier earned the link dividend — all three mechanisms combine.
  const dividendToVerifier = events.filter(
    (e) => e.type === "resource.transferred" && e.data?.reason === "link-dividend"
      && e.data?.toId === peerId && e.data?.taskId === taskId,
  );
  assert.ok(dividendToVerifier.length > 0, "the linked verifier earned a link-dividend at settlement");

  // The whole chain regenerates: world.ts emission == verifier regeneration.
  const audit = await verifyLiveChain({ dataRoot: root });
  assert.equal(audit.epochs.length, 1, "the audited chain has exactly the one epoch");
});
