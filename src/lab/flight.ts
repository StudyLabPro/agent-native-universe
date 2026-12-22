import type { FlightPanel, GenesisConfig } from "./types.js";

export const clearanceSquared = 850_000 ** 2;

/** All three squared coordinates and their sum are safe integers at these bounds. */
export function validateFlight(config: GenesisConfig): void {
  const { taskStream, agents, ticks, pressures, randomization } = config;
  const { scenes, profiles } = taskStream.flight!;
  if (agents !== 3 || randomization !== "paired-v2" || taskStream.families.length !== 1
      || taskStream.families[0] !== "concurrency" || taskStream.tasksPerTick !== 1
      || ![2, 3].includes(taskStream.deadlineTicks) || taskStream.maxBacklog < 4
      || pressures.some((p) => p.tick <= ticks) || !Array.isArray(scenes)
      || scenes.length === 0 || ticks !== scenes.length + 5) {
    throw new Error("Invalid flight schedule");
  }
  const vector = (row: number[], size: number, max: number) => Array.isArray(row)
    && row.length === size && row.every((n) => Number.isSafeInteger(n) && Math.abs(n) <= max);
  if (!Array.isArray(profiles) || profiles.length !== 3 || !profiles.every((p) => vector(p, 3 * 241, 10_000_000))
      || !scenes.every((s) => vector(s, 3, 2_000))) throw new Error("Invalid flight grid");
}

export function closestSample(profile: readonly number[], shift: readonly number[]) {
  let distance2 = Infinity, index = -1;
  for (let i = 0; i < profile.length; i += 3) {
    const x = profile[i]! + 1000 * shift[0]!;
    const y = profile[i + 1]! + 1000 * shift[1]!;
    const z = profile[i + 2]! + 1000 * shift[2]!;
    const squared = x * x + y * y + z * z;
    if (squared < distance2) {
      distance2 = squared;
      index = i / 3;
    }
  }
  return { index, distance2 };
}

/** 0 = hold, 1 = bird, 2 = drone, -1 = no feasible branch measured. */
export function chooseFlight(scores: readonly number[]): number {
  if (scores[0]! >= clearanceSquared) return 0;
  const best = scores[1]! >= scores[2]! ? 1 : 2;
  return scores[best]! >= clearanceSquared ? best : -1;
}

export function flightCase(panel: FlightPanel, index: number) {
  const shift = [...panel.scenes[index]!];
  const scores = panel.profiles.map((profile) => closestSample(profile, shift).distance2);
  return { input: { shift }, expected: chooseFlight(scores) };
}
