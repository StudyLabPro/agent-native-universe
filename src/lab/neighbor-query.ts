import { ALL_QUERY_POLICY_IDS, QUERY_BUDGETS } from "./manifest.js";
import { NeutralPolicy, type NeutralPolicyRandomSource } from "./neutral-policy.js";
import type { LogicalPolicy } from "./policy-schedule.js";
import { fromHex, weight } from "./recognition.js";
import type { LabAgentState, Observation, TaskObservation, WorldAction } from "./types.js";

type Signal = { templates: string[]; mask: string; observed: string; blocks: string[] };

/** Compare squared cosines by cross multiplication. Numerators, denominators
 * and their cross-products fit exactly in binary64 for these 128-bit cues. */
export function rankTemplates(templates: string[], mask: bigint, observed: bigint) {
  const count = weight(observed);
  return templates.map((template, label) => {
    const visible = fromHex(template) & mask;
    const numerator = weight(visible & observed) ** 2;
    const denominator = Math.max(1, count * weight(visible));
    const score = Math.floor(Math.sqrt(Math.floor(1_000_000 * numerator / denominator)));
    return { label, numerator, denominator, score };
  }).sort((a, b) => b.numerator * a.denominator - a.numerator * b.denominator || a.label - b.label);
}

export function queryPlan(signal: Signal) {
  const ranking = rankTemplates(signal.templates, fromHex(signal.mask), fromHex(signal.observed));
  const { label, score } = ranking[0]!;
  const differences = fromHex(signal.templates[label]!) ^ fromHex(signal.templates[ranking[1]!.label]!);
  const gains = signal.blocks.map((block) => weight(fromHex(block) & differences));
  return {
    disputed: Math.abs(score - 909) <= 80,
    local: score >= 909 ? label : -1,
    target: gains.indexOf(Math.max(...gains)),
  };
}

function incorporate(signal: Signal, sensor: number, values: unknown): number {
  if (typeof values !== "string" || !/^[01]{32}$/.test(values) || sensor < 0) {
    throw new Error("Invalid sensor response");
  }
  const block = fromHex(signal.blocks[sensor]!);
  let observed = fromHex(signal.observed), index = 0;
  for (let bit = 1n; bit <= block; bit <<= 1n) {
    if ((block & bit) && values[index++] === "1") observed |= bit;
  }
  const { label, score } = rankTemplates(signal.templates, fromHex(signal.mask) | block, observed)[0]!;
  return score >= 879 ? label : -1;
}

/** Stateless policy. The only private data consumed by the reader are
 * measurements received through the world's paid, delivered messages. */
export class NeighborQueryPolicy implements LogicalPolicy {
  constructor(readonly id: string) {
    if (!ALL_QUERY_POLICY_IDS.includes(id)) throw new Error("Unknown neighbor query policy");
  }

  decide(view: Observation, agent: LabAgentState, rng: NeutralPolicyRandomSource): WorldAction[] {
    if (view.agentId !== agent.id || !agent.active) throw new Error("Invalid query observation");
    const [reader, ...peers] = [...view.visibleAgents, agent.id].sort();
    if (!reader || peers.length !== 3) throw new Error("Expected three sensor peers");
    if (agent.id !== reader) {
      return (view.readings ?? []).map(({ taskId, values }) => ({
        type: "send", targetId: reader, payload: { kind: "measurement", taskId, values },
      }));
    }
    if (view.tick === 1) return peers.map((targetId) => ({ type: "connect", targetId }));
    return view.tasks.flatMap((task) => this.#act(task, peers, view, agent, rng));
  }

  #act(task: TaskObservation, peers: string[], view: Observation,
    agent: LabAgentState, rng: NeutralPolicyRandomSource): WorldAction[] {
    const taskId = task.id;
    const age = view.tick - task.createdTick;
    if (age > 3 || (age ? task.status !== "claimed" : task.status !== "available")) return [];
    const signal = task.input as Signal;
    const plan = queryPlan(signal);
    const cap = QUERY_BUDGETS[this.id];
    let ask = plan.disputed && this.id !== "query-independent-v1";
    if (cap !== undefined && ask) {
      // One new cue per tick, one reply one tick after each request.
      // At age one only the request for this cue could be outstanding.
      // Agent state keeps every receipt id even when the public window slides.
      const sent = agent.actionCounts.send ?? 0;
      if (!age) {
        const gated = this.id === "query-deadline-v1" || this.id === "query-deadline-32-v1";
        const timeFits = !gated || task.deadlineTick - task.createdTick >= 3;
        ask = timeFits && 2 * (sent + 1) <= cap;
      } else if (age === 1) {
        ask = sent > agent.inbox.length;
      } else if (age === 2) {
        ask = view.inbox.some(({ payload }) => payload.kind === "measurement" && payload.taskId === taskId);
      }
    }
    if (!age) {
      const actions: WorldAction[] = [{ type: "claimTask", taskId }];
      if (ask) {
        const target = this.id === "query-random-v1" ? rng.nextInt(peers.length) : plan.target;
        actions.push({ type: "send", targetId: peers[target]!, payload: { kind: "request", taskId } });
      }
      return actions;
    }
    const executionAge = ask ? 2 : 1;
    if (age === executionAge) {
      let result = plan.local;
      if (ask) {
        const replies = view.inbox.filter(({ payload, deliveredTick }) => payload.kind === "measurement"
          && payload.taskId === taskId && deliveredTick === view.tick - 1);
        if (replies.length !== 1) throw new Error("Expected one paid response");
        const reply = replies[0]!;
        result = incorporate(signal, peers.indexOf(reply.senderId), reply.payload.values);
      }
      return [{ type: "execute", taskId, result }];
    }
    if (age === executionAge + 1) {
      const result = agent.memory[NeutralPolicy.resultMemoryKey(taskId)];
      if (!Number.isInteger(result)) throw new Error("Missing classification");
      return [{ type: "submit", taskId, result: result! }];
    }
    return [];
  }
}
