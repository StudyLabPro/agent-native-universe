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

function integrate(agent: NanoAgent): number[] {
  const { exposedState, ephemeralState, links } = agent.snapshot();
  const next = grid(exposedState.cells);
  const inbox = ephemeralState.observedBoundaries;
  for (const link of links) {
    // ANU retains the last projection when the sender passes an unchanged turn.
    const observed = isObject(inbox) ? inbox[link] : undefined;
    if (!isObject(observed) || !isObject(observed.boundary)) {
      throw new ProtocolViolation(`Missing observation on ${link}`);
    }
    merge(next, grid(observed.boundary.cells));
  }
  return next;
}

/**
 * Exchange non-conflicting fragments of a 5×5 grid over a fixed local topology.
 * Zero denotes unknown. Each round advances observations by at most one hop.
 */
export async function exchangeObservations(
  observations: number[][],
  edges: number[][],
  rounds: number
): Promise<ObservationExchange> {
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
  const agents = initial.map(cells => {
    const agent = universe.createAgent({
      objective: { primary: "Share observed cells with neighbors", secondary: [], antiGoals: [], weights: {} },
      exposedState: { cells }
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

    // Finish all deliveries before exposing any newly learned cell for forwarding.
    const next = agents.map(integrate);
    agents.forEach((agent, i) => agent.expose({ cells: next[i]! }));
    states.push(next);
  }
  return { states, messages };
}
