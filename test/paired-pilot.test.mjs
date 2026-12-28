import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile, readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertPrefix, boundedCell } from "../experiments/genesis-1/paired-pilot.mjs";
import { expectedRun } from "../experiments/genesis-1/paired-analysis.mjs";

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), "anu-resume-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("an interrupted journal must be an exact prefix, even across a partial final line", async (t) => {
  const root = await scratch(t);
  const old = join(root, "old"), fresh = join(root, "fresh");
  await writeFile(old, '{"seq":1}\n{"seq":');
  await writeFile(fresh, '{"seq":1}\n{"seq":2}\n');
  await assertPrefix(old, fresh);
  await assert.rejects(assertPrefix(fresh, old), /prefix mismatch/);
  await writeFile(old, '{"seq":0}\n');
  await assert.rejects(assertPrefix(old, fresh), /prefix mismatch/);
  await symlink(old, join(root, "alias"));
  await assert.rejects(assertPrefix(join(root, "alias"), fresh));
});

test("a hard timeout reports the exact cell and never waits for an attestation", async (t) => {
  const root = await scratch(t);
  assert.throws(() => boundedCell(root, "", "genesis-1-default", "C", 1), /genesis-1-default\/C\/run-.*ETIMEDOUT/);
});

test("malformed prior manifests fail closed without rewriting the source", async (t) => {
  const root = await scratch(t);
  const { experimentId, universeId, runId } = expectedRun("genesis-1-default", "A");
  const path = join(root, "prior", experimentId, universeId, runId);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "manifest.json"), "malformed");
  assert.throws(() => boundedCell(join(root, "new"), join(root, "prior"), "genesis-1-default", "A"), /Invalid JSON artifact/);
  assert.equal(await readFile(join(path, "manifest.json"), "utf8"), "malformed");
});
