import assert from "node:assert/strict";
import test from "node:test";
import { ConflictDetected, exchangeObservations, ProtocolViolation } from "agent-native-universe";

const vertices = [0, 1, 2, 3];
const pairs = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
const chain = [[0, 1], [1, 2], [2, 3]];
const tracking = { trackMembers: true };
function fragments() {
  return vertices.map(i => Array.from({ length: 25 }, (_, k) => k % 4 === i ? (k % 3 ? -1 : 1) : 0));
}

test("one-hop propagation agrees with shortest paths on all 64 four-agent topologies", async () => {
  const input = fragments();
  for (let mask = 0; mask < 64; mask++) {
    const edges = pairs.filter((_, bit) => mask & (1 << bit));
    const distances = vertices.map(i => vertices.map(j => i === j ? 0 : Infinity));
    for (const [a, b] of edges) distances[a][b] = distances[b][a] = 1;
    for (const k of vertices) for (const i of vertices) for (const j of vertices) {
      distances[i][j] = Math.min(distances[i][j], distances[i][k] + distances[k][j]);
    }

    const { states, messages } = await exchangeObservations(input, edges, 3);
    const tracked = await exchangeObservations(input, edges, 3, tracking);
    assert.deepEqual(tracked.states, states);
    assert.deepEqual(tracked.messages, messages); // each source contributes distinct cells
    assert.equal(tracked.members.length, states.length);
    assert.equal(tracked.leaders.length, states.length);
    assert.equal(states.length, 4);
    assert.equal(messages.length, 3);
    for (const [round, state] of states.entries()) {
      for (const i of vertices) {
        const expected = input[i].map((_, k) => distances[i][k % 4] <= round ? input[k % 4][k] : 0);
        assert.deepEqual(state[i], expected, `mask=${mask}, round=${round}, agent=${i}`);
        const reached = vertices.filter(j => distances[i][j] <= round);
        assert.deepEqual(tracked.members[round][i], reached, `mask=${mask}, round=${round}, agent=${i}`);
        assert.equal(tracked.leaders[round][i], reached[0]);
      }
    }
  }
});

test("only messages spread membership, including when no cell distinguishes the sources", async () => {
  const empty = vertices.map(() => Array(25).fill(0));
  const isolated = await exchangeObservations(empty, [], 3, tracking);
  const split = await exchangeObservations(empty, [[0, 3], [1, 2]], 3, tracking);
  const connected = await exchangeObservations(empty, chain, 3, tracking);
  assert.deepEqual(isolated.states, connected.states);
  assert.deepEqual(split.states, connected.states);
  assert.deepEqual(isolated.messages, [0, 0, 0]);
  assert.deepEqual(isolated.members[3], [[0], [1], [2], [3]]);
  assert.deepEqual(isolated.leaders[3], vertices);
  assert.deepEqual(split.messages, [4, 4, 0]);
  assert.deepEqual(split.members[3], [[0, 3], [1, 2], [1, 2], [0, 3]]);
  assert.deepEqual(split.leaders[3], [0, 1, 1, 0]);
  assert.deepEqual(connected.messages, [6, 6, 6]);
  assert.deepEqual(connected.leaders.map(round => round[3]), [3, 2, 1, 0]);
  assert.deepEqual(connected.members.map(round => round[3]), [[3], [2, 3], [1, 2, 3], vertices]);
  assert.deepEqual(connected, await exchangeObservations(empty, [...chain].reverse(), 3, tracking));
  assert.deepEqual(connected, JSON.parse(JSON.stringify(connected)));
  connected.members[2][1].pop();
  assert.deepEqual(connected.members[2][2], vertices);
  assert.deepEqual(connected.members[3][1], vertices);
});

test("source tracking is opt-in, has a round-zero snapshot and rejects non-boolean flags", async () => {
  const same = vertices.map(() => fragments()[0]);
  const baseline = await exchangeObservations(same, chain, 3);
  assert.deepEqual(await exchangeObservations(same, chain, 3, { trackMembers: false }), baseline);
  const tracked = await exchangeObservations(same, chain, 3, tracking);
  assert.deepEqual(tracked.states, baseline.states);
  assert.deepEqual(tracked.messages, [6, 6, 6]);
  assert.deepEqual(tracked.members[3][0], vertices);
  assert.deepEqual(await exchangeObservations(same, chain, 0, tracking), {
    states: [same], messages: [], members: [[[0], [1], [2], [3]]], leaders: [vertices]
  });
  await assert.rejects(exchangeObservations(same, chain, 3, { trackMembers: "false" }), TypeError);
});

test("message counts exclude unchanged turns and include both directions of each initial projection", async () => {
  const input = fragments();
  const star = [[0, 1], [0, 2], [0, 3]];
  assert.deepEqual((await exchangeObservations(input, [], 3)).messages, [0, 0, 0]);
  assert.deepEqual((await exchangeObservations(input, [[1, 2]], 3)).messages, [2, 2, 0]);
  assert.deepEqual((await exchangeObservations(input, star, 3)).messages, [6, 6, 3]);
  assert.deepEqual((await exchangeObservations(input, chain, 3)).messages, [6, 6, 6]);
  const same = vertices.map(() => input[0]);
  assert.deepEqual((await exchangeObservations(same, chain, 3)).messages, [6, 0, 0]);
});

test("snapshots are independent, JSON-safe and invariant to edge order", async () => {
  const input = fragments();
  assert.deepEqual(await exchangeObservations(input, chain, 0), { states: [input], messages: [] });
  const result = await exchangeObservations(input, chain, 2);
  assert.deepEqual(result, await exchangeObservations(input, [...chain].reverse(), 2));
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)));
  result.states[1][0][0] = 0;
  assert.equal(result.states[2][0][0], 1);
  result.states[0][0][0] = 0;
  assert.deepEqual(input, fragments());
});

test("invalid cells, conflicting observations, malformed graphs and invalid rounds fail closed", async () => {
  const input = fragments();
  for (const rounds of [-1, 0.5, 4, NaN, Infinity]) {
    await assert.rejects(exchangeObservations(input, chain, rounds), RangeError);
  }
  for (const edge of [[0], [0, 1, 2], [0, 0], [2, 1], [-1, 0], [1, 4], [1.2, 2], [0, NaN]]) {
    await assert.rejects(exchangeObservations(input, [edge], 1));
  }
  await assert.rejects(exchangeObservations(input, [[0, 1], [0, 1]], 0), ProtocolViolation);
  await assert.rejects(exchangeObservations(input.slice(1), chain, 1), TypeError);
  for (const cells of [[], new Array(25), Array(25).fill(NaN), Array(25).fill(-2)]) {
    await assert.rejects(exchangeObservations([...input.slice(1), cells], chain, 1), TypeError);
  }
  input[3][0] = -1;
  await assert.rejects(exchangeObservations(input, [], 0), ConflictDetected);
});
