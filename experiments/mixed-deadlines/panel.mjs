/** Stage 12. Run all three logical policies on each held-out arrival stream. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { readBudget } from "../message-budget/panel.mjs";

export const panelHash = "9eef91464cd9c77331b5f633e724ff0dcf695aa5e6f2f6d7e5ac2fcdb126f88f";
export const arms = [0, 32, "deadline-32"];

async function run(path, root, mode) {
  assert.ok(mode === "run" || mode === "verify", "Usage: panel.mjs PANEL.json RUNS_ROOT run|verify");
  const raw = await readFile(path);
  assert.equal(createHash("sha256").update(raw).digest("hex"), panelHash);
  const { libraries } = JSON.parse(raw);
  assert.equal(libraries.length, 40);
  const rows = [];
  for (const [i, lib] of libraries.entries()) {
    assert.equal(lib.library, 50 + i);
    assert.equal(lib.samples.length, 80);
    assert.equal(lib.samples.filter((s) => s.label === -1).length, 40);
    for (const d of [2, 3]) assert.equal(lib.deadlines.filter((t) => t === d).length, 40);
    const cells = await Promise.all(arms.map((arm) => readBudget(root, lib, lib.deadlines, arm, mode)));
    for (const field of ["tasksHash", "configHash", "labels"]) {
      assert.equal(new Set(cells.map((c) => c[field])).size, 1);
    }
    rows.push(...cells);
    console.error(rows.length, "/ 120 replayed", lib.library);
  }
  assert.equal(new Set(rows.map((r) => r.runId)).size, 120);
  assert.equal(new Set(rows.map((r) => r.tasksHash)).size, 40);
  console.log(JSON.stringify(rows));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await run(...process.argv.slice(2));
