import { compareCodeUnits } from "./canonical.js";
import type { ObservationFrame } from "./environment.js";
import { NeutralPolicy, solveTask } from "./neutral-policy.js";
import type { LogicalPolicy } from "./policy-schedule.js";
import { DeterministicRng } from "./rng.js";
import type { LabAgentState, Observation, WorldAction, WorldState } from "./types.js";

import { QUEUE_POLICY_IDS } from "./manifest.js";

export function witnessOrder(seed: string, taskId: string, activeAtBirth: readonly string[]): string[] {
  return new DeterministicRng("queue-witness-v1:" + seed).fork(taskId).shuffle(activeAtBirth);
}

/**
 * Only the observation boundary sees the whole queue. Compute a task's audience
 * once per snapshot. A withdrawal cannot give a new worker direct visibility.
 * A delivered message conveys a reference to a task, never an oracle.
 */
export function queueViews(frame: ObservationFrame, state: WorldState, seed: string, policyId: string):
  (id: string) => { frame: ObservationFrame; routes: NonNullable<Observation["routes"]> } {
  const roster = Object.keys(state.agents).sort(compareCodeUnits);
  const active = frame.activeAgentIds;
  const full = policyId.endsWith("-full-v1");
  const views = new Map(active.map((id) => [id, {
    visible: new Set<string>(),
    routes: [] as NonNullable<Observation["routes"]>,
  }]));
  for (const task of frame.visibleTasks) {
    if (task.status !== "available") continue;
    const order = witnessOrder(seed, task.id, roster.filter((id) => (
      (state.agents[id]!.retiredTick ?? Infinity) > task.createdTick
    )));
    const witnesses = (full ? order : order.slice(0, 4)).filter((id) => views.has(id));
    for (const id of witnesses) views.get(id)!.visible.add(task.id);
    const age = frame.tick - task.createdTick;
    if (policyId.startsWith("queue-peer-") && !full && age >= 3 && age <= 12 && age % 3 === 0) {
      const sender = witnesses[0];
      const targetId = order[3 + age / 3];
      if (sender && targetId && views.has(targetId)) {
        views.get(sender)!.routes.push({ kind: "referral", taskId: task.id, targetId });
      }
    }
    if (policyId.startsWith("queue-central-") && frame.tick === Math.max(2, task.createdTick)) {
      const targetId = active[0];
      const sender = witnesses.find((id) => id !== targetId);
      if (targetId && sender) views.get(sender)!.routes.push({ kind: "report", taskId: task.id, targetId });
    }
  }
  return (id: string) => {
    const { visible, routes } = views.get(id)!;
    for (const entry of frame.agentsById[id]!.inbox) {
      const taskId = entry.message?.payload.taskId;
      if (typeof taskId === "string") visible.add(taskId);
    }
    const visibleTasks = frame.visibleTasks.filter((task) => task.claimedBy === id || visible.has(task.id));
    return { frame: { ...frame, visibleTasks }, routes };
  };
}

/** All decisions operate on the worker's own frozen projection. */
export class QueuePolicy implements LogicalPolicy {
  readonly #dispatchers = new Map<string, { cursor: number; own: Set<string> }>();

  constructor(readonly id: string) {
    if (!QUEUE_POLICY_IDS.includes(id)) throw new Error("Unknown queue policy");
  }

  decide(view: Observation, agent: LabAgentState): WorldAction[] {
    if (agent.id !== view.agentId || !agent.active || !view.routes) throw new Error("Invalid queue observation");
    const roster = [...view.visibleAgents, agent.id].sort(compareCodeUnits);
    const sends: WorldAction[] = view.routes.map(({ kind, targetId, taskId }) => ({
      type: "send", targetId, payload: { kind, taskId },
    }));
    // Establish each undirected link once in every cell. Only send from tick two.
    if (view.tick === 1) {
      for (const targetId of roster) if (agent.id < targetId) sends.push({ type: "connect", targetId });
    }
    const central = this.id.startsWith("queue-central-");
    const assigned = new Set<string>();
    if (central) {
      for (const { payload } of view.inbox) {
        if (payload.kind === "assignment" && typeof payload.taskId === "string") assigned.add(payload.taskId);
      }
      if (roster[0] === agent.id) {
        const dispatcher = this.#dispatchers.get(agent.id) ?? { cursor: 0, own: new Set<string>() };
        this.#dispatchers.set(agent.id, dispatcher);
        // The dispatcher only consumes reports, even under full visibility.
        const reports = view.inbox.flatMap(({ deliveredTick, payload }) => (
          deliveredTick === view.tick - 1 && payload.kind === "report" && typeof payload.taskId === "string"
            ? [payload.taskId] : []
        )).sort(compareCodeUnits);
        for (const taskId of reports) {
          const targetId = roster[dispatcher.cursor++ % roster.length]!;
          if (targetId === agent.id) dispatcher.own.add(taskId);
          else sends.push({ type: "send", targetId, payload: { kind: "assignment", taskId } });
        }
        for (const taskId of dispatcher.own) {
          if (view.tasks.some((task) => task.id === taskId && task.status === "available")) assigned.add(taskId);
          else dispatcher.own.delete(taskId);
        }
      }
    }
    const claimed = view.tasks.find((task) => task.status === "claimed" && task.claimedBy === agent.id);
    if (claimed) {
      const key = NeutralPolicy.resultMemoryKey(claimed.id);
      const work: WorldAction = Object.hasOwn(agent.memory, key)
        ? { type: "submit", taskId: claimed.id, result: agent.memory[key]! }
        : { type: "execute", taskId: claimed.id, result: solveTask(claimed) };
      return [work, ...sends];
    }
    const available = view.tasks.filter((task) => task.status === "available" && (!central || assigned.has(task.id)));
    if (!available.length) return sends;
    const oldest = available.filter((task) => task.createdTick === available[0]!.createdTick);
    const choice = oldest[roster.indexOf(agent.id) % oldest.length]!;
    return [{ type: "claimTask", taskId: choice.id }, ...sends];
  }
}
