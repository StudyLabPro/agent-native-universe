/** Bound every producer and verifier. Never wait on an absent completion file. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { resolve, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  EvidenceStore, openRegularFileNoFollow, withAnchoredDirectory, runGenesis, createLogicalPolicyById, LAB_POLICY_ID,
} from "../../dist/lab/index.js";
import { analyse, arms, expectedConfig, expectedRun, seeds, verifyArm } from "./paired-analysis.mjs";

const self = fileURLToPath(import.meta.url);
const timeoutMs = 900_000;

async function readLog(path) {
  const file = await openRegularFileNoFollow(path, constants.O_RDONLY);
  try {
    const { size } = await file.stat();
    assert.ok(size > 0 && size <= 32 * 1024 * 1024, "Unexpected pilot log size");
    const bytes = await file.readFile();
    assert.equal(bytes.length, size, "Pilot log changed while reading");
    return bytes;
  } finally {
    await file.close();
  }
}

/** An interrupted file may end mid-event. Every existing byte must match. */
export async function assertPrefix(previous, recovered) {
  const prefix = await readLog(previous);
  const journal = await readLog(recovered);
  assert.ok(journal.subarray(0, prefix.length).equals(prefix), "Pilot event prefix mismatch");
}

async function directoryExists(path) {
  try {
    return await withAnchoredDirectory(path, {}, async () => true);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function runCell(root, previous, seed, arm) {
  const manifest = expectedRun(seed, arm);
  const { experimentId, universeId, runId, policyId } = manifest;
  const store = (dir) => new EvidenceStore(dir, experimentId, universeId, { runId });
  const current = store(root);
  const prior = previous ? store(previous) : undefined;
  // Read-only reuse is allowed only after full reconstruction in verifyArm.
  const hasPrior = prior && await directoryExists(prior.directory);
  if (hasPrior) {
    assert.deepEqual(await prior.readManifest(), manifest);
    await prior.readConfig();
  }
  const usePrior = hasPrior && await prior.readFinalAttestation();
  if (usePrior) {
    assert.ok(!(await current.readFinalAttestation()), "Ambiguous duplicate final run");
    return verifyArm(previous, seed, arm);
  }
  if (!(await current.readFinalAttestation())) {
    await runGenesis({
      runsRoot: root, universeId, config: expectedConfig(seed, arm),
      ...(policyId === LAB_POLICY_ID ? {} : { policy: createLogicalPolicyById(policyId) }),
    });
  }
  const row = await verifyArm(root, seed, arm);
  if (hasPrior) await assertPrefix(prior.eventsPath, current.eventsPath);
  return row;
}

export function boundedCell(root, previous, seed, arm, timeout = timeoutMs) {
  const expected = expectedRun(seed, arm);
  assert.ok(Number.isSafeInteger(timeout) && timeout > 0 && timeout <= timeoutMs);
  const result = spawnSync(process.execPath, [self, "--cell", root, previous, seed, arm], {
    timeout, killSignal: "SIGKILL", encoding: "utf8",
  });
  const label = seed + "/" + arm + "/" + expected.runId;
  if (result.error || result.signal || result.status !== 0) {
    const reason = result.error?.code ?? result.signal ?? result.stderr.trim();
    throw new Error(label + " failed: " + reason + ". Preserve the run directory and inspect the evidence.");
  }
  const row = JSON.parse(result.stdout);
  assert.equal(row.runId, expected.runId);
  return row;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] === "--cell") {
    assert.equal(process.argv.length, 7);
    console.log(JSON.stringify(await runCell(...process.argv.slice(3))));
  } else {
    assert.ok([3, 4].includes(process.argv.length), "Usage: paired-pilot.mjs RUNS [PREVIOUS_RUNS]");
    const root = resolve(process.argv[2]);
    const previous = process.argv[3] ? resolve(process.argv[3]) : "";
    if (previous) {
      assert.ok(relative(root, previous).startsWith(".." + sep) && relative(previous, root).startsWith(".." + sep),
        "Use separate run roots");
      assert.ok(await directoryExists(resolve(previous, "genesis-1")), "Prior experiment root is missing");
    }
    const rows = [];
    for (const seed of seeds) for (const arm of arms) {
      rows.push(boundedCell(root, previous, seed, arm));
      console.error(seed, arm, "replayed", rows.length, "/ 25");
    }
    console.log(JSON.stringify(analyse(rows), null, 2));
  }
}
