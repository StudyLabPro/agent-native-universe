import { compareCodeUnits, hashValue } from "./canonical.js";
import type { PolicyDecision } from "./policy-schedule.js";
import { DeterministicRng } from "./rng.js";
import type { GenesisConfig, RunManifest, RunSummary, WorldState } from "./types.js";

/** Both the live scheduler and replay must use exactly this assignment. */
export function experimentStreams(manifest: RunManifest, config: GenesisConfig) {
  if (config.randomization === "paired-v2") {
    const realizationSeed = config.taskStream.realizationSeed;
    if (!realizationSeed) throw new Error("A paired world requires a realization seed");
    const world = new DeterministicRng(hashValue({
      domain: "agent-native-universe/lab/world/v2", realizationSeed,
    }));
    const policy = new DeterministicRng(hashValue({
      domain: "agent-native-universe/lab/policy/v2",
      seed: config.seed, universeId: manifest.universeId, policyId: manifest.policyId,
    }));
    return { root: world, policy, pressure: world.fork("pressure"), resolution: world.fork("resolution") };
  }

  const root = new DeterministicRng(hashValue({
    domain: "agent-native-universe/lab/logical-universe/v1",
    runId: manifest.runId,
    universeId: manifest.universeId,
    seed: config.seed,
  }));
  return { root, policy: root.fork("policy"), pressure: root.fork("pressure"), resolution: root.fork("resolution") };
}

/**
 * A shuffle of a variable-length list would change the relative priority of
 * the remaining actions when one policy abstains. Use one priority per slot
 * (tick, agent, local action index), with a deterministic tie break.
 */
export function resolveOrder(
  config: GenesisConfig, rng: DeterministicRng, tick: number, decisions: readonly PolicyDecision[],
): PolicyDecision[] {
  const round = rng.fork(tick);
  if (config.randomization !== "paired-v2") return round.shuffle(decisions);
  return decisions.map((decision) => ({
    decision,
    priority: round.fork(decision.actorId).fork(decision.localIndex).nextUint64(),
  })).sort((a, b) => (
    a.priority !== b.priority ? (a.priority < b.priority ? -1 : 1)
      : compareCodeUnits(a.decision.actorId, b.decision.actorId) || a.decision.localIndex - b.decision.localIndex
  )).map(({ decision }) => decision);
}

/** Bind actual admissions and withdrawals, including feedback from the backlog limit. */
export function pairedExposure(config: GenesisConfig, state: WorldState): Pick<RunSummary, "exposure"> {
  if (config.randomization !== "paired-v2") return {};
  const tasks = Object.values(state.tasks)
    .sort((a, b) => compareCodeUnits(a.id, b.id))
    .map(({ id, family, input, createdTick, deadlineTick }) => ({ id, family, input, createdTick, deadlineTick }));
  const retired = Object.values(state.agents)
    .filter((agent) => agent.retiredTick !== undefined)
    .sort((a, b) => compareCodeUnits(a.id, b.id))
    .map((agent) => ({ id: agent.id, tick: agent.retiredTick! }));
  return { exposure: { tasksHash: hashValue(tasks), retired } };
}

export function assertMatchedExposures(runs: readonly RunSummary[]): void {
  const reference = runs[0]?.exposure;
  if (!reference || runs.some(({ exposure }) => !exposure || hashValue(exposure) !== hashValue(reference))) {
    throw new Error("Paired comparison refused: actual task admissions or retirements differ across arms");
  }
}
