import { ConflictDetected, ProtocolViolation } from "../core/errors.js";
import type { NanoAgent } from "../core/nano-agent.js";
import { isObject } from "../core/utils.js";
import { Universe } from "./universe.js";

const AGENTS = 4;
const CELLS = 25;

export interface ObservationExchange {
  /** states[round][agent][cell], including the initial observations at round zero. */
  states: number[][][];
  /** Successful one-way boundary transfers per round, excluding passed turns. */
  messages: number[];
}

export interface TrackedObservationExchange extends ObservationExchange {
  /** Sorted source indices known to each agent at the end of each round, including round zero. */
  members: number[][][];
  /** Smallest locally known source index in each round, including round zero. */
  leaders: number[][];
}

function grid(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== CELLS) {
    throw new TypeError("Each observation must contain 25 cells");
  }
  return Array.from(value, cell => {
    if (cell !== -1 && cell !== 0 && cell !== 1) throw new TypeError("Expected a cell in {-1, 0, 1}");
    return cell === 0 ? 0 : cell;
  });
}

function merge(target: number[], incoming: number[]): void {
  for (const [index, cell] of incoming.entries()) {
    if (cell === 0) continue;
    if (target[index] !== 0 && target[index] !== cell) {
      throw new ConflictDetected(`Conflicting observations at cell ${index}`);
    }
    target[index] = cell;
  }
}

function mergeMembers(known: Set<number>, incoming: unknown): void {
  if (!Array.isArray(incoming) || !incoming.length || incoming.length > AGENTS) {
    throw new ProtocolViolation("Missing or invalid observation sources");
  }
  for (const id of incoming) {
    if (!Number.isInteger(id) || id < 0 || id >= AGENTS) {
      throw new ProtocolViolation("Invalid observation source index");
    }
    known.add(id);
  }
}

function integrate(agent: NanoAgent, trackMembers: boolean) {
  const { exposedState, ephemeralState, links } = agent.snapshot();
  const cells = grid(exposedState.cells);
  const known = new Set<number>();
  if (trackMembers) mergeMembers(known, exposedState.members);
  const inbox = ephemeralState.observedBoundaries;
  for (const link of links) {
    // ANU retains the last projection when the sender passes an unchanged turn.
    const observed = isObject(inbox) ? inbox[link] : undefined;
    if (!isObject(observed) || !isObject(observed.boundary)) {
      throw new ProtocolViolation(`Missing observation on ${link}`);
    }
    merge(cells, grid(observed.boundary.cells));
    if (trackMembers) mergeMembers(known, observed.boundary.members);
  }
  return { cells, members: [...known].sort((a, b) => a - b) };
}

/**
 * Exchange non-conflicting fragments of a 5×5 grid over a fixed local topology.
 * Zero denotes unknown. Each round advances observations by at most one hop.
 * With tracking enabled, agents also forward the indices of known sources.
 */
export function exchangeObservations(
  observations: number[][],
  edges: number[][],
  rounds: number,
  options: { trackMembers: true }
): Promise<TrackedObservationExchange>;
export function exchangeObservations(
  observations: number[][],
  edges: number[][],
  rounds: number,
  options?: { trackMembers?: boolean }
): Promise<ObservationExchange>;
export async function exchangeObservations(
  observations: number[][],
  edges: number[][],
  rounds: number,
  { trackMembers = false }: { trackMembers?: boolean } = {}
): Promise<ObservationExchange | TrackedObservationExchange> {
  if (typeof trackMembers !== "boolean") throw new TypeError("Expected boolean trackMembers");
  if (!Number.isInteger(rounds) || rounds < 0 || rounds > 3) {
    throw new RangeError("Expected zero to three rounds");
  }
  if (!Array.isArray(observations) || observations.length !== AGENTS) {
    throw new TypeError("Expected four observations");
  }
  if (!Array.isArray(edges)) throw new TypeError("Expected an array of edges");
  const initial = Array.from(observations, grid);
  // Validate consistency even for disconnected agents. No agent sees this union.
  const validation = new Array<number>(CELLS).fill(0);
  for (const cells of initial) merge(validation, cells);

  const universe = new Universe();
  const agents = initial.map((cells, i) => {
    const agent = universe.createAgent({
      objective: { primary: "Share observed cells with neighbors", secondary: [], antiGoals: [], weights: {} },
      exposedState: trackMembers ? { cells, members: [i] } : { cells }
    });
    agent.activate();
    return agent;
  });
  for (const edge of edges) {
    if (!Array.isArray(edge) || edge.length !== 2) throw new TypeError("Expected a pair of agent indices");
    const [i, j] = edge;
    if (i === undefined || j === undefined || !Number.isInteger(i) || !Number.isInteger(j)
      || i < 0 || i >= j || j >= AGENTS) {
      throw new RangeError("Each edge must satisfy 0 <= i < j < 4");
    }
    universe.connect({ left: agents[i]!.id, right: agents[j]!.id });
  }

  const states = [initial];
  const members = [initial.map((_, i) => [i])];
  const messages: number[] = [];
  const start = Date.now();
  for (let round = 0; round < rounds; round++) {
    const report = await universe.evolve({
      now: start + round,
      discovery: false,
      protocolAdaptation: false,
      maxLinkTurnsPerRound: 2
    });
    if (report.errors.length) throw new ProtocolViolation(report.errors.map(error => error.message).join("; "));
    messages.push(report.events.filter(event => event.type === "boundary_synchronized").length);

    // Neither cells nor source indices can cross a second link in this round.
    const next = agents.map(agent => integrate(agent, trackMembers));
    next.forEach((projection, i) => agents[i]!.expose(trackMembers ? projection : { cells: projection.cells }));
    states.push(next.map(projection => projection.cells));
    if (trackMembers) members.push(next.map(projection => projection.members));
  }
  if (!trackMembers) return { states, messages };
  const leaders = members.map(round => round.map(local => local[0]!));
  return { states, messages, members, leaders };
}
