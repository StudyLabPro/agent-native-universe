import type { JsonObject } from "../core/types.js";
import { chooseFlight, clearanceSquared, closestSample } from "./flight.js";
import { FLIGHT_POLICY_IDS } from "./manifest.js";
import { NeutralPolicy } from "./neutral-policy.js";
import type { LogicalPolicy } from "./policy-schedule.js";
import type { LabAgentState, Observation, WorldAction } from "./types.js";

const key = (taskId: string, branch: number) => "flight:" + taskId + ":" + branch;

function measure(actions: WorldAction[], profiles: number[][], taskId: string, shift: number[], branch: number) {
  const sample = closestSample(profiles[branch]!, shift);
  const id = key(taskId, branch);
  actions.push({ type: "reason", subject: id },
    { type: "store", key: id, value: { taskId, branch, ...sample } });
  return sample.distance2;
}

/** A peer gets its scene either at shared arrival or through a delivered request.
 * Only paid reports can bring its assessment back to the reader. */
export class FlightPolicy implements LogicalPolicy {
  constructor(readonly id: string) {
    if (!FLIGHT_POLICY_IDS.includes(id)) throw new Error("Unknown flight policy");
  }

  decide(view: Observation, agent: LabAgentState): WorldAction[] {
    const profiles = view.flightProfiles;
    const roster = [...view.visibleAgents, view.agentId].sort();
    if (!profiles || roster.length !== 3 || !agent.active || view.agentId !== agent.id) {
      throw new Error("Invalid flight observation");
    }
    const reader = roster[0]!;
    const actions: WorldAction[] = [];
    const branch = roster.indexOf(agent.id);
    if (view.tick === 1) return branch ? [] : roster.slice(1).map((targetId) => ({ type: "connect", targetId }));
    const distributed = this.id === "flight-request-v1" || this.id === "flight-adaptive-v1";
    const early = (deadline: number) => this.id === "flight-adaptive-v1" && deadline === 2;
    if (branch) {
      const send = (taskId: string, shift: number[]) => {
        const distance2 = measure(actions, profiles, taskId, shift, branch);
        actions.push({ type: "send", targetId: reader, payload: { kind: "score", taskId, branch, distance2 } });
      };
      for (const t of view.tasks) {
        if (t.createdTick === view.tick && early(t.deadlineTick - t.createdTick)) {
          send(t.id, (t.input as { shift: number[] }).shift);
        }
      }
      for (const { deliveredTick, payload, senderId } of view.inbox) {
        if (deliveredTick === view.tick - 1 && payload.kind === "request" && senderId === reader) {
          send(payload.taskId as string, payload.shift as number[]);
        }
      }
      return actions;
    }

    for (const task of view.tasks) {
      const taskId = task.id;
      const { shift } = task.input as { shift: number[] };
      const age = view.tick - task.createdTick;
      const push = early(task.deadlineTick - task.createdTick);
      if (age === 0) {
        actions.push({ type: "claimTask", taskId });
        const hold = measure(actions, profiles, taskId, shift, 0);
        if (this.id === "flight-exhaustive-v1" || (this.id === "flight-matched-v1" && hold < clearanceSquared)) {
          for (const move of [1, 2]) measure(actions, profiles, taskId, shift, move);
        } else if (hold < clearanceSquared && !push) {
          if (distributed) {
            for (const targetId of roster.slice(1)) {
              actions.push({ type: "send", targetId, payload: { kind: "request", taskId, shift } });
            }
          } else {
            measure(actions, profiles, taskId, shift, shift[1]! >= 0 ? 1 : 2);
          }
        }
        continue;
      }
      if (task.status !== "claimed") continue; // The engine has already expired or evaluated it.
      const stored = [0, 1, 2].map((i) => agent.memory[key(taskId, i)] as JsonObject | undefined);
      const scores = stored.map((s) => s === undefined ? -1 : s.distance2 as number);
      if (scores[0]! < 0) throw new Error("Missing local hold assessment");
      const needsPeers = distributed && (push || scores[0]! < clearanceSquared);
      const executeAt = needsPeers && !push ? 2 : 1;
      if (age === executeAt) {
        if (needsPeers) {
          for (const { deliveredTick, senderId, payload } of view.inbox) {
            if (deliveredTick !== view.tick - 1 || payload.taskId !== taskId || payload.kind !== "score") continue;
            const source = roster.indexOf(senderId);
            if (source < 1 || payload.branch !== source || scores[source] !== -1
                || typeof payload.distance2 !== "number" || !Number.isSafeInteger(payload.distance2)) {
              throw new Error("Invalid flight reply");
            }
            scores[source] = payload.distance2;
          }
          if (scores.includes(-1)) throw new Error("Incomplete flight comparison");
        }
        actions.push({ type: "execute", taskId, result: chooseFlight(scores) });
      } else if (age === executeAt + 1) {
        const result = agent.memory[NeutralPolicy.resultMemoryKey(taskId)];
        if (!Number.isInteger(result)) throw new Error("Missing flight result");
        actions.push({ type: "submit", taskId, result: result! });
      }
    }
    return actions;
  }
}
