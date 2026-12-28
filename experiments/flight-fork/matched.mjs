import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { cell, loadFlight, sampleMotion } from "./scenes.mjs";
import { runCell } from "./panel.mjs";

export function compare(report, rows) {
  assert.equal(rows.length, 40);
  assert.equal(new Set(rows.map((r) => r.runId)).size, 40);
  const result = { protocol: "matched-local-v1", runs: 40, events: 0 };
  for (const [i, row] of rows.entries()) {
    const world = report.worlds[i];
    const request = world.runs[2];
    assert.equal(row.policy, "matched");
    assert.equal(row.configHash, request.configHash);
    assert.equal(row.tasksHash, request.tasksHash);
    assert.equal(row.tested, request.tested);
    assert.equal(row.choices, world.reference);
    assert.equal(row.ages, "2".repeat(40));
    assert.equal(row.messages, 0);
    assert.equal(row.credits, request.credits - request.messages + request.ages.split("x").length - 1);
    result.events += row.events;
    const arm = result[world.deadline === 2 ? "two" : "three"] ??= {
      correct: 0, expired: 0, scored: 0, messages: 0, credits: 0, savedVsRequest: 0, savedVsAdaptive: 0,
    };
    arm.correct += row.choices.length;
    arm.scored += [...row.tested].reduce((n, mask) => n + (mask === "7" ? 3 : 1), 0);
    arm.credits += row.credits;
    arm.savedVsRequest += request.credits - row.credits;
    arm.savedVsAdaptive += world.runs[3].credits - row.credits;
  }
  return { ...result, rows };
}

async function run(repo, root, mode) {
  assert.ok(mode === "run" || mode === "verify", "Usage: matched.mjs ECO_REPO RUN_ROOT run|verify");
  const report = JSON.parse(await readFile(new URL("./report.json", import.meta.url)));
  const portal = await loadFlight(repo);
  const rows = [];
  for (const { seed, deadline, scenes } of report.worlds) {
    const spec = cell(seed, sampleMotion(portal, deadline), scenes, deadline, "flight-matched-v1");
    rows.push(await runCell(spec, root, mode));
  }
  console.log(JSON.stringify(compare(report, rows), null, 2));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await run(...process.argv.slice(2));
