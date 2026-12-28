/**
 * Live-only referral bonus (design: reward routing work to a specialist).
 *
 * What is proven here: when one agent refers an available task to a peer over
 * a link, and that peer goes on to complete it, the referrer earns a
 * `referral-bonus` from the treasury — AND the chain still passes the protocol
 * verifier, because world.ts emits the bonus and the verifier regenerates it
 * from the same shared function. A desync fails `verifyLiveChain` here rather
 * than in production. No provider, no network, no clock.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PPM } from "../dist/lab/types.js";
import { externalTaskId } from "../dist/lab/epoch-rules.js";
import { InboxEvaluator } from "../dist/lab/live/evaluator-port.js";
import { RecordedTaskSource } from "../dist/lab/live/task-source.js";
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
 * N0001 (referrer): connects to N0002, then refers the external task to it
 * with a send while the task is still available. N0002 (referee): claims the
 * external task the tick AFTER it first sees it — giving the referral a tick
 * to be recorded first — then submits.
 */
function referralCognition(referrer, referee, taskSlug) {
  let connected = false;
  let referred = false;
  const seen = new Set();
  return {
    id: "cognition-live-test-v1:referral:cb65536",
    cohort: "C",
    async propose(requests) {
      return requests.map((request) => {
        const { agentId, observation, tick } = request;
        let actions = [{ type: "observe" }];
        const external = observation.tasks.find(
          (t) => t.family === "external" && t.status === "available",
        );
        if (agentId === referrer) {
          if (!connected) {
            connected = true;
            actions = [{ type: "connect", targetId: referee }];
          } else if (!referred && external !== undefined) {
            referred = true;
            actions = [{ type: "send", targetId: referee, payload: { referTask: external.id } }];
          }
        } else if (agentId === referee) {
          const mine = observation.tasks.filter(
            (t) => t.status === "claimed" && t.claimedBy === agentId,
          );
          if (mine.length > 0) {
            actions = [{ type: "submit", taskId: mine[0].id, result: { answer: "done" } }];
          } else if (external !== undefined) {
            if (seen.has(external.id)) actions = [{ type: "claimTask", taskId: external.id }];
            else seen.add(external.id);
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

test("a referrer earns a bonus when the specialist it routed a task to completes it, and the chain verifies", async (t) => {
  const root = await tempDir(t, "anu-live-referral-");
  const base = liveTestConfig();
  const config = {
    ...base,
    // The test config's default reward is a single credit; 15% of it floors to
    // zero, so give the reward real magnitude to exercise the referral maths.
    acceptedTaskReward: { ...base.acceptedTaskReward, credits: 300, llmTokens: 60000 },
  };

  const referrer = "N0001";
  const referee = "N0002";
  const input = { kind: "external", slug: "ref", prompt: "p", rubric: "r" };
  const record = { tick: 4, deadlineTick: 45, slug: "ref", prompt: "p", rubric: "r" };
  const taskId = externalTaskId(4, 45, input);

  await mkdir(join(root, "verdicts"), { recursive: true });
  await writeFile(
    join(root, "verdicts", "inbox.jsonl"),
    JSON.stringify({ taskId, qualityPpm: PPM, content: "ok", rationale: "accepted" }) + "\n",
    "utf8",
  );

  const [epoch] = await runLiveUniverse({
    dataRoot: root,
    config,
    cognition: referralCognition(referrer, referee, "ref"),
    taskSource: new RecordedTaskSource([record]),
    evaluator: new InboxEvaluator(join(root, "verdicts", "inbox.jsonl")),
    epochs: 1,
  });

  const events = await readEvents(root, epoch.runId);

  // The referee actually completed the referred task (path not vacuous).
  const mainReward = events.filter(
    (e) => e.type === "resource.transferred" && e.data?.reason === "accepted-task" && e.data?.toId === referee,
  );
  assert.ok(mainReward.length > 0, "the referee was rewarded for completing the referred task");

  // The referrer earned a referral bonus.
  const referralBonus = events.filter(
    (e) => e.type === "resource.transferred" && e.data?.reason === "referral-bonus" && e.data?.toId === referrer,
  );
  assert.ok(referralBonus.length > 0, "the referrer earned a referral-bonus");

  // The whole chain regenerates: world.ts emission == verifier regeneration.
  const audit = await verifyLiveChain({ dataRoot: root });
  assert.equal(audit.epochs.length, 1, "the audited chain has exactly the one epoch");
});
