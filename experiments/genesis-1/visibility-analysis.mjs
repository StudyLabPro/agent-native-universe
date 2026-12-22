/** Calculate the preregistered comparison on the complete verified panel. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { DeterministicRng, LAB_PAIRED_ENGINE_VERSION } from "../../dist/lab/index.js";
import { panel, seeds } from "./visibility-panel.mjs";

const sum = (rows, field) => rows.reduce((s, row) => s + row[field], 0);
const schemes = ["independent", "peer", "central"];
const workload = 1203;
const resamples = 100_000;

export function pairedInterval(deltas) {
  assert.equal(deltas.length, seeds.length);
  assert.ok(deltas.every((n) => Number.isSafeInteger(n) && Math.abs(n) <= workload));
  const rng = new DeterministicRng("visibility-v1-bootstrap");
  const sums = new Int32Array(resamples);
  // The sampled units are matched seeds. Reusing the draws for the control
  // keeps that comparison paired too. Both arms share a fixed denominator.
  for (let i = 0; i < sums.length; i++) {
    for (let j = 0; j < seeds.length; j++) sums[i] += deltas[rng.nextInt(seeds.length)];
  }
  sums.sort();
  const pct = (d) => 100 * d / (seeds.length * workload);
  return {
    meanDifferencePP: pct(deltas.reduce((s, d) => s + d, 0)),
    percentile95PP: [0.025, 0.975].map((q) => pct(sums[Math.ceil(q * resamples) - 1])),
    resamples,
  };
}

export function decision({ wins, percentile95PP, extraAccepted, extraMessages, centralDominates }) {
  const stable = wins >= 20 && percentile95PP[0] > 0;
  const withinBudget = extraAccepted > 0 && extraMessages <= 10 * extraAccepted;
  return { stable, withinBudget, recommendPeer: stable && withinBudget && !centralDominates };
}

function verifyPanel(rows) {
  assert.equal(rows.length, panel.length, "Incomplete panel");
  const reference = new Map();
  for (const [i, row] of rows.entries()) {
    const { seed, scheme, visibility, manifest } = panel[i];
    assert.deepEqual([row.seed, row.scheme, row.visibility], [seed, scheme, visibility]);
    assert.equal(row.runId, manifest.runId);
    assert.equal(row.configHash, manifest.configHash);
    assert.match(row.commitment, /^sha256:[a-f0-9]{64}$/);
    assert.match(row.finalEventHash, /^[a-f0-9]{64}$/);
    assert.equal(row.created, workload);
    assert.ok(Number.isSafeInteger(row.events) && row.events > 0);
    for (const n of [row.accepted, row.pending, row.expired, row.messages, row.loadAccepted,
      row.counts.referral, row.counts.report, row.counts.assignment]) {
      assert.ok(Number.isSafeInteger(n) && n >= 0);
    }
    assert.equal(row.accepted + row.pending + row.expired, workload);
    assert.equal(row.messages, row.counts.report + row.counts.referral + row.counts.assignment);
    assert.ok(row.messages <= 4 * workload && row.loadAccepted <= Math.min(700, row.accepted));
    if (scheme !== "central") assert.equal(row.counts.report + row.counts.assignment, 0);
    if (scheme !== "peer" || visibility === "full") assert.equal(row.counts.referral, 0);
    assert.equal(row.curve.length, 24);
    for (const [index, point] of row.curve.entries()) {
      const previous = row.curve[index - 1];
      assert.equal(point.tick, (index + 1) * 25);
      for (const key of ["accepted", "messages"]) {
        assert.ok(Number.isSafeInteger(point[key]) && point[key] >= (previous?.[key] ?? 0));
      }
    }
    assert.deepEqual(row.curve.at(-1), { tick: 600, messages: row.messages, accepted: row.accepted });
    assert.match(row.exposure.tasksHash, /^[a-f0-9]{64}$/);
    assert.equal(row.exposure.retired.length, 3);
    assert.ok(row.exposure.retired.every((retirement) => retirement.tick === 300));
    if (!reference.has(seed)) reference.set(seed, row.exposure);
    assert.deepEqual(row.exposure, reference.get(seed), "Mismatched task or withdrawal realization");
  }
  assert.equal(new Set([...reference.values()].map((world) => world.tasksHash)).size, seeds.length,
    "Repeated world realization");
}

function describe(group) {
  const created = sum(group, "created");
  const accepted = sum(group, "accepted");
  return {
    created, accepted, messages: sum(group, "messages"), successPct: 100 * accepted / created,
    expired: sum(group, "expired"), pending: sum(group, "pending"),
    loadAccepted: sum(group, "loadAccepted"), loadCreated: 700 * group.length,
    curve: group[0].curve.map(({ tick }, i) => {
      const points = group.map((row) => row.curve[i]);
      assert.ok(points.every((p) => p.tick === (i + 1) * 25));
      return { tick, messages: sum(points, "messages"), accepted: sum(points, "accepted") };
    }),
  };
}

function compare(rows, visibility) {
  const groups = Object.fromEntries(schemes.map((scheme) => [
    scheme, rows.filter((row) => row.scheme === scheme && row.visibility === visibility),
  ]));
  const estimates = Object.fromEntries(schemes.map((key) => [key, describe(groups[key])]));
  const { independent, peer, central } = estimates;
  const differences = groups.peer.map((r, i) => r.accepted - groups.independent[i].accepted);
  const extraAccepted = peer.accepted - independent.accepted;
  const extraMessages = peer.messages - independent.messages;
  const contrast = {
    differences,
    wins: differences.filter((d) => d > 0).length,
    losses: differences.filter((d) => d < 0).length,
    ties: differences.filter((d) => d === 0).length,
    ...pairedInterval(differences),
    extraAccepted, extraMessages,
    messagesPerExtraCompletion: extraAccepted > 0 ? extraMessages / extraAccepted : null,
    centralDominates: central.accepted >= peer.accepted && central.messages < peer.messages,
  };
  return { estimates, peerMinusIndependent: contrast };
}

export function analyse(rows) {
  verifyPanel(rows);
  const partial = compare(rows, "partial");
  const full = compare(rows, "full");
  // With no outside recipients, peer and independent must have identical
  // control outcomes. A discrepancy indicates an uncontrolled mechanism.
  assert.deepEqual(full.estimates.peer, full.estimates.independent);
  assert.equal(full.peerMinusIndependent.ties, seeds.length);
  return {
    protocol: "visibility-v1", engineVersion: LAB_PAIRED_ENGINE_VERSION,
    agents: 16, ticks: 600, partialWitnesses: 4, maxSendsPerTask: 4, loadWindow: [401, 575],
    seedPairs: seeds.length, runs: rows.length, events: sum(rows, "events"),
    primary: "partial", decision: decision(partial.peerMinusIndependent), partial, full,
    rows,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.equal(process.argv.length, 3, "Usage: visibility-analysis.mjs VERIFIED_ROWS.json");
  const rows = JSON.parse(await readFile(process.argv[2], "utf8"));
  const report = analyse(rows);
  // Keep each full cost curve on one line. Readers can still inspect and
  // diff individual seed records, and recompute estimates from this file.
  const pretty = JSON.stringify(report, null, 2);
  const data = pretty.replace(/"curve": \[\n[\s\S]*?\n +\]/g,
    (s) => '"curve": ' + JSON.stringify(JSON.parse(s.slice(s.indexOf("[")))));
  assert.deepEqual(JSON.parse(data), report);
  console.log(data);
}
