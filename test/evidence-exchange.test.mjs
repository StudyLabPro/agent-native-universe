import assert from "node:assert/strict";
import test from "node:test";
import { exchangeEvidence, ProtocolViolation, Universe } from "agent-native-universe";

const vertices = [0, 1, 2, 3];
const pairs = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
const chain = [[0, 1], [1, 2], [2, 3]];
const event = (source, cell, version, value) => ({ source, cell, version, value });

test("all 64 topologies propagate provenance, local disagreement and no guesses one hop at a time", async () => {
  const events = [event(0, 8, 1, -1), event(1, 8, 1, 1), event(2, 8, 3, 1), event(3, 24, 1, 0)];
  for (let mask = 0; mask < 64; mask++) {
    const edges = pairs.filter((_, i) => mask & (1 << i));
    const d = vertices.map(i => vertices.map(j => i === j ? 0 : Infinity));
    for (const [i, j] of edges) d[i][j] = d[j][i] = 1;
    for (const k of vertices) for (const i of vertices) for (const j of vertices) {
      d[i][j] = Math.min(d[i][j], d[i][k] + d[k][j]);
    }
    const trace = await exchangeEvidence({ events, edges, rounds: 3 });
    for (const r of vertices) for (const i of vertices) {
      const expected = events.filter(e => d[i][e.source] <= r);
      const signs = new Set(expected.map(e => e.value).filter(v => v !== 0));
      const state = Array(25).fill(0);
      if (signs.size === 1) state[8] = [...signs][0];
      assert.deepEqual(trace.states[r][i], state);
      assert.deepEqual(trace.evidence[r][i], expected);
      assert.deepEqual(trace.conflicts[r][i], signs.size === 2 ? [8] : []);
    }
  }
});

test("a withdrawal survives delay, loops and stale replays, while another source remains visible", async () => {
  const old = event(0, 2, 1, 1), retract = event(0, 2, 2, 0);
  const other = event(2, 2, 1, -1);
  const events = [old, other];
  const arrivals = [[], [], [], [retract], [old]];
  const trace = await exchangeEvidence({ events, edges: chain, rounds: 7, arrivals });
  assert.deepEqual(trace.conflicts[3], [[2], [2], [2], [2]]);
  assert.deepEqual(trace.conflicts[4], [[], [], [2], [2]]);
  assert.deepEqual(trace.conflicts[5], [[], [], [], [2]]);
  assert.deepEqual(trace.conflicts[6], [[], [], [], []]);
  assert.deepEqual(trace.states[7].map(s => s[2]), [-1, -1, -1, -1]);
  for (const local of trace.evidence[7]) assert.deepEqual(local, [retract, other]);
  assert.deepEqual(trace.evidence[0][0], [old]);
  const corrected = event(0, 2, 3, -1);
  const restored = await exchangeEvidence({ events, edges: chain, rounds: 8, arrivals: [...arrivals, [corrected]] });
  for (const local of restored.evidence[8]) assert.deepEqual(local, [corrected, other]);
  assert.deepEqual(restored, JSON.parse(JSON.stringify(restored)));
});

test("ties preserve conflicting versions until superseded and never use an implicit majority", async () => {
  const minus = event(0, 0, 2, -1), plus = event(0, 0, 2, 1), revoked = event(0, 0, 2, 0);
  for (const collision of [minus, revoked]) {
    const events = [plus, event(0, 0, 1, 1), collision, plus];
    const a = await exchangeEvidence({ events, edges: pairs, rounds: 3, arrivals: [[], [event(0, 0, 3, 1)]] });
    const b = await exchangeEvidence({ events: events.toReversed(), edges: pairs.toReversed(), rounds: 3,
      arrivals: [[], [event(0, 0, 3, 1)]] });
    assert.deepEqual(a, b);
    assert.deepEqual(a.conflicts[1], [[0], [0], [0], [0]]);
    assert.deepEqual(a.states[1].map(s => s[0]), [0, 0, 0, 0]);
    assert.deepEqual(a.states[2].map(s => s[0]), [1, 1, 1, 1]);
    assert.deepEqual(a.conflicts[2], [[], [], [], []]);
  }
});

test("UTF-8 byte counts include echoes and duplicate paths, excluding passes and duplicate input", async () => {
  const origin = event(0, 3, 1, 1);
  const edges = [[0, 1], [0, 2], [1, 3], [2, 3]];
  const trace = await exchangeEvidence({ events: [origin, origin], edges, rounds: 4 });
  assert.deepEqual(trace, await exchangeEvidence({ events: [origin], edges, rounds: 4 }));
  assert.deepEqual(trace.messages, [2, 4, 2, 0]);
  assert.deepEqual(trace.duplicates, [0, 3, 2, 0]);
  assert.deepEqual(trace.evidence[2][3], [origin]);
  let bytes = 0;
  for (const [r, transfers] of trace.transfers.entries()) {
    assert.equal(trace.messages[r], transfers.length);
    const size = transfers.reduce((sum, { from, to, wire, bytes }) => {
      assert.equal(wire, JSON.stringify({ [from < to ? "left" : "right"]: { 3: [1, 2] } }));
      assert.equal(bytes, Buffer.byteLength(wire, "utf8"));
      return sum + bytes;
    }, 0);
    assert.equal(trace.bytes[r], size);
    bytes += size;
  }
  assert.equal(trace.totalBytes, bytes);
  assert.equal(trace.totalMessages, 8);
  const silent = await exchangeEvidence({ events: [], edges: pairs, rounds: 3 });
  assert.deepEqual(silent.messages, [0, 0, 0]);
  assert.equal(silent.totalBytes, 0);
});

test("only changes cross a link and stale records cannot resurrect a claim", async () => {
  const events = [event(0, 0, 1, 1), event(0, 1, 1, 1)];
  const trace = await exchangeEvidence({ events, edges: [[0, 1]], rounds: 3, arrivals: [[], [event(0, 0, 2, 0)]] });
  assert.equal(trace.transfers[1].find(t => t.from === 0).wire, '{"left":{"0":[2,4]}}');
  assert.equal(trace.stale[1], 1);
  assert.deepEqual(trace.evidence[3][0], [event(0, 0, 2, 0), events[1]]);
  assert.deepEqual(trace.evidence[3][1], trace.evidence[3][0]);
});

test("the observer may stop before any traffic or after any barrier and receives detached frames", async () => {
  const events = [event(0, 3, 1, -1), event(1, 3, 1, 1)];
  const arrivals = [[], [event(1, 3, 2, 0)]];
  const input = { events, edges: chain, rounds: 4, arrivals };
  for (let stopRound = 0; stopRound <= input.rounds; stopRound++) {
    const expected = await exchangeEvidence({ ...input, rounds: stopRound, arrivals: arrivals.slice(0, stopRound) });
    const frames = [];
    const actual = await exchangeEvidence(input, async frame => {
      frames.push(structuredClone(frame));
      const round = frame.round;
      frame.states[0][3] = 42;
      frame.conflicts[0].push(-1);
      frame.evidence[0][0].value = 0;
      frame.totalBytes = -1;
      await new Promise(resolve => setImmediate(resolve));
      return round === stopRound;
    });
    assert.deepEqual(actual, expected);
    assert.deepEqual(frames, expected.states.map((states, round) => ({
      round, states, conflicts: expected.conflicts[round], evidence: expected.evidence[round],
      totalBytes: expected.bytes.slice(0, round).reduce((n, x) => n + x, 0),
      totalMessages: expected.messages.slice(0, round).reduce((n, x) => n + x, 0)
    })));
  }
  assert.deepEqual(await exchangeEvidence(input, () => false), await exchangeEvidence(input));
});

test("a missing or failed observer decision aborts exchange", async () => {
  const input = { events: [event(0, 3, 1, 1)], edges: chain, rounds: 4 };
  await assert.rejects(exchangeEvidence(input, null), TypeError);
  await assert.rejects(exchangeEvidence(input, () => undefined), TypeError);
  await assert.rejects(exchangeEvidence(input, async () => "false"), TypeError);
  const visited = [];
  await assert.rejects(exchangeEvidence(input, async ({ round }) => {
    visited.push(round);
    if (round === 1) throw new Error("observer closed");
    return false;
  }), /observer closed/);
  assert.deepEqual(visited, [0, 1]);
});

test("evidence snapshots are isolated and incomplete or speculative input fails closed", async () => {
  const events = [event(0, 0, 1, 1)];
  const input = { events, edges: chain, rounds: 3 };
  const pending = exchangeEvidence(input);
  events[0].value = -1;
  const trace = await pending;
  assert.equal(trace.states[3][3][0], 1);
  trace.evidence[0][0][0].value = 0;
  assert.equal(trace.evidence[3][3][0].value, 1);
  for (const change of [{ source: 4 }, { source: -1 }, { source: 0.5 }, { cell: 25 }, { cell: -1 },
    { version: 0 }, { version: 2 ** 53 }, { version: NaN }, { value: true }, { value: 2 }, { inferred: true }]) {
    await assert.rejects(exchangeEvidence({ ...input, events: [{ ...events[0], ...change }] }));
  }
  for (const rounds of [-1, 1.5, 65, NaN]) await assert.rejects(exchangeEvidence({ ...input, rounds }), RangeError);
  for (const edge of [[0, 0], [3, 1], [0, 4], [2.5, 3], [1]]) {
    await assert.rejects(exchangeEvidence({ ...input, edges: [edge] }));
  }
  await assert.rejects(exchangeEvidence({ ...input, arrivals: [[], [], [], []] }), RangeError);
  await assert.rejects(exchangeEvidence({ ...input, edges: [[0, 1], [0, 1]] }), ProtocolViolation);
});

test("boundary and adaptation callbacks receive only data already shared on their own link", async () => {
  const objective = { primary: "observe", secondary: [], antiGoals: [], weights: {} };
  const u = new Universe(), seen = [];
  const inspect = ({ peer }) => {
    seen.push(structuredClone(peer));
    peer.exposedState.output = "changed by callback";
    return null;
  };
  const a = u.createAgent({ objective, behavior: { projectBoundaryState: inspect, suggestProtocolPatch: inspect } });
  const b = u.createAgent({ objective, privateState: { hidden: 1 }, durableState: { hidden: 2 },
    ephemeralState: { hidden: 3 }, exposedState: { output: 4, filtered: 5 },
    behavior: { projectBoundaryState: ({ self }) => ({ output: self.exposedState.output }) } });
  a.activate(); b.activate();
  const link = u.connect({ left: a.id, right: b.id });
  const report = await u.evolve({ discovery: false, protocolAdaptation: false });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(seen, [{ id: b.id, lifecycle: "active", exposedState: {} }]);
  const before = link.snapshot();
  b.think({ hidden: 6 });
  b.expose({ output: 7 });
  await a.projectBoundary(b.snapshot(), before);
  await a.suggestProtocolPatch(b.snapshot(), before);
  const publicPeer = { id: b.id, lifecycle: "active", exposedState: { output: 4 } };
  assert.deepEqual(seen.slice(1), [publicPeer, publicPeer]);
  assert.deepEqual(before.state.right, { output: 4 });
  assert.equal(b.snapshot().exposedState.output, 7);
});
