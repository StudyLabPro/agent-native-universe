import { ProtocolViolation } from "../core/errors.js";
import type { JsonObject } from "../core/types.js";
import { deepClone, isObject, jsonByteLength } from "../core/utils.js";
import { Universe } from "./universe.js";

const AGENTS = 4;
const CELLS = 25;
// Bit sets preserve ties between mutually incompatible reports at a single version.
const NEGATIVE = 1;
const POSITIVE = 2;
const WITHDRAWN = 4;

export interface EvidenceEvent {
  source: number;
  cell: number;
  version: number;
  value: -1 | 0 | 1;
}

export interface EvidenceRequest {
  events: readonly EvidenceEvent[];
  edges: readonly (readonly number[])[];
  rounds: number;
  /** Additional source-local events, ingested before each exchange round. */
  arrivals?: readonly (readonly EvidenceEvent[])[];
}

/** A detached readout after a barrier, including the initial round zero. */
export interface EvidenceFrame {
  round: number;
  states: number[][];
  conflicts: number[][];
  evidence: EvidenceEvent[][];
  totalBytes: number;
  totalMessages: number;
}

export type EvidenceStopAfter = (frame: EvidenceFrame) => boolean | Promise<boolean>;

export interface EvidenceTransfer {
  from: number;
  to: number;
  /** UTF-8 JSON of the exact successful LinkProtocol state delta. */
  wire: string;
  bytes: number;
}

export interface EvidenceTrace {
  states: number[][][];
  conflicts: number[][][];
  /** Latest observations by source, including tombstones and equal-version conflicts. */
  evidence: EvidenceEvent[][][];
  messages: number[];
  bytes: number[];
  /** Redundant records received over links. Repeated input records are coalesced before transmission. */
  duplicates: number[];
  stale: number[];
  transfers: EvidenceTransfer[][];
  totalBytes: number;
  totalMessages: number;
}

type Registers = Record<string, [number, number]>;

function validateIndex(n: number, count: number, name: string) {
  if (!Number.isSafeInteger(n) || n < 0 || n >= count) throw new RangeError("Invalid " + name);
}

function batch(events: readonly EvidenceEvent[]): EvidenceEvent[] {
  if (!Array.isArray(events)) throw new TypeError("Expected an array of evidence events");
  return Array.from(events, (event: EvidenceEvent) => {
    if (!event || typeof event !== "object" || Array.isArray(event)
      || Object.keys(event).length !== 4
      || !["source", "cell", "version", "value"].every(key => Object.hasOwn(event, key))) {
      throw new TypeError("Expected exactly source, cell, version and value");
    }
    const { source, cell, version, value } = event;
    validateIndex(source, AGENTS, "source");
    validateIndex(cell, CELLS, "cell");
    if (!Number.isSafeInteger(version) || version < 1) throw new RangeError("Invalid version");
    if (value !== 0 && value !== -1 && value !== 1) throw new TypeError("Invalid evidence value");
    return { source, cell, version, value };
  });
}

/** Join by maximum version per (source, cell), with set union at equal version. */
function join(target: Registers, key: string, version: number, mask: number) {
  const previous = target[key];
  if (previous) {
    if (previous[0] > version) return "stale";
    if (previous[0] === version) {
      mask |= previous[1];
      if (previous[1] === mask) return "duplicate";
    }
  }
  target[key] = [version, mask];
  return "changed";
}

function ingest(views: Registers[], events: EvidenceEvent[]) {
  for (const { source, cell, version, value } of events) {
    const mask = value === 0 ? WITHDRAWN : value === 1 ? POSITIVE : NEGATIVE;
    join(views[source]!, String(source * CELLS + cell), version, mask);
  }
}

function project(view: Registers) {
  const values = Array<number>(CELLS).fill(0);
  const evidence: EvidenceEvent[] = [];
  for (const [key, [version, mask]] of Object.entries(view)) {
    const source = Math.floor(Number(key) / CELLS);
    const cell = Number(key) % CELLS;
    if (mask & NEGATIVE) evidence.push({ source, cell, version, value: -1 });
    if (mask & POSITIVE) evidence.push({ source, cell, version, value: 1 });
    if (mask & WITHDRAWN) evidence.push({ source, cell, version, value: 0 });
    // A clean withdrawal silences only this source. A tied withdrawal is ambiguous.
    if (mask !== WITHDRAWN) values[cell] = values[cell]! | mask;
  }
  const conflicts: number[] = [];
  const cells = values.map((mask, cell) => {
    if (mask === NEGATIVE) return -1;
    if (mask === POSITIVE) return 1;
    if (mask !== 0) conflicts.push(cell);
    return 0;
  });
  return { cells, conflicts, evidence };
}

/**
 * Forward only observed registers over the real alternating local links.
 * Display cells are derived after each barrier and never become input evidence.
 */
export async function exchangeEvidence(
  { events, edges, rounds, arrivals = [] }: EvidenceRequest,
  stopAfter?: EvidenceStopAfter
): Promise<EvidenceTrace> {
  if (stopAfter !== undefined && typeof stopAfter !== "function") throw new TypeError("Expected a stopAfter function");
  if (!Number.isSafeInteger(rounds) || rounds < 0 || rounds > 64) throw new RangeError("Expected 0–64 rounds");
  if (!Array.isArray(arrivals) || arrivals.length > rounds) throw new RangeError("Invalid arrival schedule");
  if (!Array.isArray(edges)) throw new TypeError("Expected an array of edges");
  const schedule = Array.from(arrivals, batch);
  const views: Registers[] = Array.from({ length: AGENTS }, () => ({}));
  ingest(views, batch(events));
  const universe = new Universe();
  const agents = views.map(view => {
    const agent = universe.createAgent({
      objective: { primary: "Exchange source observations", secondary: [], antiGoals: [], weights: {} },
      exposedState: view
    });
    agent.activate();
    return agent;
  });
  const positions = new Map(agents.map((agent, index) => [agent.id, index]));
  for (const edge of edges) {
    if (!Array.isArray(edge) || edge.length !== 2) throw new TypeError("Expected a pair of agent indices");
    const [left, right] = edge;
    validateIndex(left, AGENTS, "left endpoint");
    validateIndex(right, AGENTS, "right endpoint");
    if (left >= right) throw new RangeError("Each edge must satisfy 0 <= i < j < 4");
    universe.connect({ left: agents[left]!.id, right: agents[right]!.id });
  }
  const trace: EvidenceTrace = {
    states: [], conflicts: [], evidence: [], messages: [], bytes: [], duplicates: [], stale: [],
    transfers: [], totalBytes: 0, totalMessages: 0
  };
  for (let round = 0; round <= rounds; round++) {
    if (round > 0) {
      ingest(views, schedule[round - 1] ?? []);
      agents.forEach((agent, i) => agent.expose(views[i]!));
      const report = await universe.evolve({
        now: round, discovery: false, protocolAdaptation: false, lifecycleReview: false, maxLinkTurnsPerRound: 2
      });
      if (report.errors.length) throw new ProtocolViolation(report.errors.map(e => e.message).join("; "));
      const transfers: EvidenceTransfer[] = [];
      for (const event of report.events) {
        if (event.type !== "boundary_synchronized") continue;
        const rev = event.detail.revision;
        const link = universe.requireLink(event.linkId!).snapshot();
        const change = typeof rev === "number" ? link.revisions[rev - 1] : undefined;
        const from = positions.get(event.agentId!);
        const to = positions.get(event.peerId!);
        if (from === undefined || to === undefined || change?.kind !== "state" || change.author !== event.agentId) {
          throw new ProtocolViolation("Invalid evidence transfer revision");
        }
        transfers.push({ from, to, wire: JSON.stringify(change.delta), bytes: jsonByteLength(change.delta) });
      }
      transfers.sort((a, b) => a.from - b.from || a.to - b.to);
      let duplicates = 0, stale = 0;
      for (const { from, to, wire } of transfers) {
        const delta = JSON.parse(wire) as JsonObject;
        const payload = delta[from < to ? "left" : "right"];
        if (!isObject(payload)) throw new ProtocolViolation("Missing evidence payload");
        for (const [key, pair] of Object.entries(payload)) {
          if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "number" || typeof pair[1] !== "number") {
            throw new ProtocolViolation("Malformed evidence register");
          }
          const status = join(views[to]!, key, pair[0], pair[1]);
          if (status === "duplicate") duplicates++;
          if (status === "stale") stale++;
        }
      }
      const bytes = transfers.reduce((sum, t) => sum + t.bytes, 0);
      trace.transfers.push(transfers);
      trace.messages.push(transfers.length);
      trace.bytes.push(bytes);
      trace.duplicates.push(duplicates);
      trace.stale.push(stale);
      trace.totalMessages += transfers.length;
      trace.totalBytes += bytes;
    }
    const snapshots = views.map(project);
    const states = snapshots.map(s => s.cells);
    const conflicts = snapshots.map(s => s.conflicts);
    const evidence = snapshots.map(s => s.evidence);
    trace.states.push(states);
    trace.conflicts.push(conflicts);
    trace.evidence.push(evidence);
    if (stopAfter) {
      const stop = await stopAfter(deepClone({
        round, states, conflicts, evidence, totalBytes: trace.totalBytes, totalMessages: trace.totalMessages
      }));
      if (typeof stop !== "boolean") throw new TypeError("Expected a boolean stopAfter decision");
      if (stop) break;
    }
  }
  return trace;
}
