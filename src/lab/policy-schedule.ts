import { QUEUE_POLICY_IDS } from "./manifest.js";
import { attachReadings } from "./recognition.js";
import { queueViews } from "./queue-policy.js";
import { compareCodeUnits } from "./canonical.js";
import { createObservationFrame, observeWorldFromFrame } from "./environment.js";
import type { NeutralPolicyRandomSource } from "./neutral-policy.js";
import type {
  LabAgentState,
  NeutralPolicyCheckpoint,
  Observation,
  WorldAction,
  RecognitionPanel,
  WorldState,
} from "./types.js";

export interface LogicalPolicy {
  readonly id: string;
  decide(observation: Observation, agent: LabAgentState, rng: NeutralPolicyRandomSource): WorldAction[];
  /**
   * Resumable policies expose the RNG-stream state that makes their decision
   * schedule reproducible after a restart. Absent on a policy whose decisions
   * cannot be reconstructed deterministically (a baseline with fixed, not
   * random, routing) — such a policy's world checkpoint records `policy: null`
   * and the world refuses to resume it rather than guess.
   */
  checkpoint?(): NeutralPolicyCheckpoint;
  restore?(checkpoint: NeutralPolicyCheckpoint, root: NeutralPolicyRandomSource): void;
}

export interface PolicyDecision {
  actorId: string;
  localIndex: number;
  action: WorldAction;
}

export interface DeferredPolicyViolation {
  actorId: string;
  reason: string;
}

export interface PolicyDecisionBatch {
  observations: Observation[];
  decisions: PolicyDecision[];
  violations: DeferredPolicyViolation[];
}

/**
 * Derive one policy decision batch from a single immutable world snapshot.
 *
 * The live engine and authoritative replay share this function so agent order,
 * observation boundaries, policy failures, and local action indexes cannot
 * drift into two subtly different protocol implementations.
 */
export function decidePolicyTick(
  snapshot: WorldState,
  tick: number,
  policy: LogicalPolicy,
  policyRng: NeutralPolicyRandomSource,
  realizationSeed?: string,
  recognition?: RecognitionPanel,
  flightProfiles?: number[][],
): PolicyDecisionBatch {
  const queue = QUEUE_POLICY_IDS.includes(policy.id);
  if (queue && !realizationSeed) throw new Error("Queue policy missing the world seed");
  const frame = createObservationFrame(snapshot, tick, queue || recognition !== undefined || flightProfiles !== undefined);
  const project = queue ? queueViews(frame, snapshot, realizationSeed!, policy.id) : undefined;
  const agentIds = [...frame.activeAgentIds].sort(compareCodeUnits);
  const policyAgents = new Map(agentIds.map((agentId) => [
    agentId,
    deepFreeze(structuredClone(snapshot.agents[agentId]!)),
  ]));
  const observations: Observation[] = [];
  const decisions: PolicyDecision[] = [];
  const violations: DeferredPolicyViolation[] = [];

  for (const agentId of agentIds) {
    const projection = project?.(agentId);
    const observation = observeWorldFromFrame(projection?.frame ?? frame, agentId);
    if (projection) observation.routes = projection.routes;
    if (recognition) attachReadings(observation, recognition, snapshot, agentIds);
    if (flightProfiles) observation.flightProfiles = flightProfiles;
    observations.push(observation);
    try {
      const actions = policy.decide(
        deepFreeze(structuredClone(observation)),
        policyAgents.get(agentId)!,
        policyRng,
      );
      for (const [localIndex, action] of actions.entries()) {
        decisions.push({ actorId: agentId, localIndex, action: structuredClone(action) });
      }
    } catch (error) {
      violations.push({
        actorId: agentId,
        reason: `policy error: ${errorMessage(error)}`,
      });
    }
  }

  return { observations, decisions, violations };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  }
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
