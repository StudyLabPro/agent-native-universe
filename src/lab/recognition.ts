import type { GenesisConfig, Observation, RecognitionPanel, WorldState } from "./types.js";

const HEX = /^[0-9a-f]{32}$/;
const FULL = (1n << 128n) - 1n;
export const fromHex = (value: string): bigint => BigInt("0x" + value);

export function weight(value: bigint): number {
  let count = 0;
  while (value > 0n) {
    count++;
    value &= value - 1n;
  }
  return count;
}

/** One finite, fully bound memory_recall stream per library. */
export function validateRecognition(config: GenesisConfig): void {
  const { templates, samples, deadlines } = config.taskStream.recognition!;
  const { taskStream, ticks, agents, randomization } = config;
  if (agents !== 4 || randomization !== "paired-v2" || taskStream.families.length !== 1
      || taskStream.families[0] !== "memory_recall" || taskStream.tasksPerTick !== 1
      || ![2, 3].includes(taskStream.deadlineTicks) || taskStream.maxBacklog < 4
      || config.pressures.some((p) => p.tick <= ticks)
      || !Array.isArray(samples) || !samples.length || ticks !== samples.length + 5) {
    throw new Error("Invalid recognition schedule");
  }
  if (deadlines !== undefined && (taskStream.deadlineTicks !== 3 || !Array.isArray(deadlines)
      || deadlines.length !== samples.length || [...deadlines].some((d) => d !== 2 && d !== 3))) {
    throw new Error("Invalid recognition deadlines");
  }
  const isVector = (v: unknown): v is string => typeof v === "string" && HEX.test(v);
  if (!Array.isArray(templates) || templates.length !== 8 || new Set(templates).size !== 8
      || !templates.every((v) => isVector(v) && weight(fromHex(v)) === 64)) {
    throw new Error("Invalid recognition templates");
  }
  for (const { cue, label, mask, blocks } of samples) {
    if (!isVector(cue) || weight(fromHex(cue)) !== 64 || !Number.isInteger(label) || label < -1 || label >= 8
        || !Array.isArray(blocks) || blocks.length !== 3
        || ![mask, ...blocks].every((v) => isVector(v) && weight(fromHex(v)) === 32)
        || blocks.reduce((all, v) => all | fromHex(v), fromHex(mask)) !== FULL) {
      throw new Error("Invalid recognition sample");
    }
  }
}

export function recognitionCase(panel: RecognitionPanel, index: number) {
  const { cue, mask, blocks, label } = panel.samples[index]!;
  const observed = (fromHex(cue) & fromHex(mask)).toString(16).padStart(32, "0");
  return {
    input: { templates: [...panel.templates], mask, observed, blocks: [...blocks] },
    expected: label,
  };
}

/** The reader never receives a reading here. A peer can measure only its
 * own block of the task the reader has just asked it to check. */
export function attachReadings(
  view: Observation, panel: RecognitionPanel, state: WorldState, roster: readonly string[],
): void {
  const sensor = roster.indexOf(view.agentId) - 1;
  if (sensor < 0) return;
  view.readings = [];
  for (const request of view.inbox) {
    if (request.deliveredTick !== view.tick - 1 || request.payload.kind !== "request") continue;
    const taskId = request.payload.taskId;
    const task = typeof taskId === "string" ? state.tasks[taskId] : undefined;
    if (!task || request.senderId !== roster[0] || task.claimedBy !== request.senderId
        || task.createdTick !== request.sentTick || task.status !== "claimed") {
      throw new Error("Invalid sensor request");
    }
    const sample = panel.samples[task.createdTick - 2]!;
    const mask = fromHex(sample.blocks[sensor]!);
    // Pack the 32 requested coordinates from low to high bit index.
    let values = "";
    const cue = fromHex(sample.cue);
    for (let bit = 1n; bit <= mask; bit <<= 1n) {
      if (bit & mask) values += bit & cue ? "1" : "0";
    }
    view.readings.push({ taskId: task.id, values });
  }
}
