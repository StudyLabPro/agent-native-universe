import { hashValue } from "./canonical.js";
import { validateGenesisConfig } from "./config.js";
import { deterministicId } from "./ids.js";
import { LAB_SCHEMA_VERSION, type GenesisConfig, type RunManifest } from "./types.js";

export const LAB_ENGINE_VERSION = "genesis-logical-v1.1.0";
/**
 * Cognitive runs get their own identity on purpose. Evidence produced with a
 * model in the loop must never be mistaken for evidence a seed alone can
 * reproduce, and a verifier that regenerates the neutral decision stream must
 * refuse it rather than silently disagree.
 *
 * v1.1.0: the manifest carries `cognitionId` and hashes it into the runId, so
 * consulting a different model, endpoint or consultation budget can never
 * collide with — and silently recover — a run made with another one. v1.0.0
 * evidence lacked that binding and is refused rather than reinterpreted.
 */
export const LAB_COGNITIVE_ENGINE_VERSION = "genesis-cognitive-v1.1.0";
export const LAB_PAIRED_ENGINE_VERSION = "genesis-paired-v2.0.0";
export function logicalEngineVersion(config: GenesisConfig): string {
  return config.randomization === "paired-v2" ? LAB_PAIRED_ENGINE_VERSION : LAB_ENGINE_VERSION;
}
export const LAB_POLICY_ID = "neutral-backpressure-v1";
/**
 * Control-arm policies (experiment plan §33). Registered here because the
 * manifest is the authority on which implementation identities evidence may
 * claim; the implementations live in baselines.ts.
 */
export const BASELINE_CENTRAL_DISPATCH_ID = "baseline-central-dispatch-v1";
export const BASELINE_FIXED_ROLES_ID = "baseline-fixed-roles-v1";
export const BASELINE_NO_LINKS_ID = "baseline-no-links-v1";
export const QUEUE_POLICY_IDS = Object.freeze([
  "queue-independent-partial-v1", "queue-peer-partial-v1", "queue-central-partial-v1",
  "queue-independent-full-v1", "queue-peer-full-v1", "queue-central-full-v1",
]);
export const QUERY_POLICY_IDS = Object.freeze([
  "query-independent-v1", "query-targeted-v1", "query-random-v1",
]);
// The three original identities and their three-tick schedule stay fixed.
// Each cap counts both directions, including the sensor reply.
export const QUERY_BUDGETS: Readonly<Record<string, number>> = Object.freeze({
  "query-budget-0-v1": 0, "query-budget-8-v1": 8, "query-budget-16-v1": 16,
  "query-budget-32-v1": 32, "query-budget-64-v1": 64, "query-budget-160-v1": 160,
  "query-deadline-v1": 160, "query-deadline-32-v1": 32,
});
export const ALL_QUERY_POLICY_IDS = Object.freeze([...QUERY_POLICY_IDS, ...Object.keys(QUERY_BUDGETS)]);
export const PRIMARY_FLIGHT_POLICY_IDS = Object.freeze([
  "flight-local-v1", "flight-exhaustive-v1", "flight-request-v1", "flight-adaptive-v1",
]);
export const FLIGHT_POLICY_IDS = Object.freeze([...PRIMARY_FLIGHT_POLICY_IDS, "flight-matched-v1"]);
export const LAB_BASELINE_POLICY_IDS: readonly string[] = Object.freeze([
  BASELINE_CENTRAL_DISPATCH_ID,
  BASELINE_FIXED_ROLES_ID,
  BASELINE_NO_LINKS_ID,
  ...QUEUE_POLICY_IDS,
  ...ALL_QUERY_POLICY_IDS,
  ...FLIGHT_POLICY_IDS,
]);
/** `cohort-a-…` through `cohort-c-…`, as built by `CohortPolicy`. */
const COHORT_POLICY_PATTERN = /^cohort-[abc]-neutral-backpressure-v1$/;
export const LAB_TASK_GENERATOR_ID = "deterministic-task-stream-v1";

export interface RunManifestOptions {
  policyId?: string;
  mode?: "logical" | "cognitive";
  /**
   * Identity of the cognition port a cognitive run consults (model, endpoint,
   * consultation budget). Required in cognitive mode and hashed into the
   * runId; forbidden in logical mode, where no such treatment exists.
   */
  cognitionId?: string;
}

function assertValidCognitionId(cognitionId: string): void {
  if (
    typeof cognitionId !== "string"
    || cognitionId.length === 0
    || cognitionId.length > 128
    || /[\u0000-\u001F\u007F]/.test(cognitionId)
  ) {
    throw new Error("Cognition id must be a non-empty control-character-free string of at most 128 characters");
  }
}

/** Fail closed when evidence targets semantics other than this exact projector. */
export function assertLabManifestImplementation(manifest: RunManifest): void {
  if (typeof manifest.experimentId !== "string" || manifest.experimentId.length === 0) {
    throw new Error("Lab manifest experimentId must be a non-empty string");
  }
  if (typeof manifest.runId !== "string" || manifest.runId.length === 0) {
    throw new Error("Lab manifest runId must be a non-empty string");
  }
  if (typeof manifest.universeId !== "string" || !/^U[0-9]{4,8}$/.test(manifest.universeId)) {
    throw new Error("Lab manifest universeId is invalid");
  }
  if (typeof manifest.seed !== "string" || manifest.seed.trim().length === 0) {
    throw new Error("Lab manifest seed must be a non-empty string");
  }
  if (typeof manifest.configHash !== "string" || !/^[a-f0-9]{64}$/.test(manifest.configHash)) {
    throw new Error("Lab manifest configHash must be a lowercase SHA-256 digest");
  }
  if (manifest.schemaVersion !== LAB_SCHEMA_VERSION) {
    throw new Error(`Unsupported lab manifest schemaVersion ${String(manifest.schemaVersion)}`);
  }
  const cognitive = manifest.mode === "cognitive";
  const expectedEngine = cognitive ? LAB_COGNITIVE_ENGINE_VERSION : LAB_ENGINE_VERSION;
  if (manifest.engineVersion !== expectedEngine && (cognitive || manifest.engineVersion !== LAB_PAIRED_ENGINE_VERSION)) {
    throw new Error(`Unsupported lab engineVersion ${manifest.engineVersion}; expected ${expectedEngine}`);
  }
  if (manifest.mode !== "logical" && !cognitive) {
    throw new Error(`Unsupported lab execution mode ${String(manifest.mode)}`);
  }
  // A cognitive run is steered by recorded answers, so its policy is a cohort
  // wrapper. A logical run must remain exactly the neutral policy.
  const policyValid = cognitive
    ? COHORT_POLICY_PATTERN.test(manifest.policyId)
    : manifest.policyId === LAB_POLICY_ID || LAB_BASELINE_POLICY_IDS.includes(manifest.policyId);
  if (!policyValid) {
    throw new Error(
      `Unsupported lab policyId ${manifest.policyId}; expected ${cognitive ? "a cohort policy" : LAB_POLICY_ID}`,
    );
  }
  if (manifest.taskGeneratorId !== LAB_TASK_GENERATOR_ID) {
    throw new Error(
      `Unsupported lab taskGeneratorId ${manifest.taskGeneratorId}; expected ${LAB_TASK_GENERATOR_ID}`,
    );
  }
  // The consulted model is part of what the evidence claims. A cognitive
  // manifest without it could silently stand in for a run of any model.
  if (cognitive) {
    assertValidCognitionId(manifest.cognitionId as string);
  } else if (manifest.cognitionId !== undefined) {
    throw new Error("A logical manifest must not carry a cognitionId");
  }
}

export function createRunManifest(
  config: GenesisConfig,
  universeId: string,
  options: RunManifestOptions = {},
): RunManifest {
  validateGenesisConfig(config);
  if (!/^U[0-9]{4,8}$/.test(universeId)) {
    throw new Error("Universe id must match U0001-style notation");
  }
  const policyId = options.policyId ?? LAB_POLICY_ID;
  if (typeof policyId !== "string" || policyId.length === 0 || policyId.length > 128) {
    throw new Error("Policy id must be a non-empty string of at most 128 characters");
  }
  if (FLIGHT_POLICY_IDS.includes(policyId) !== (config.taskStream.flight !== undefined)) {
    throw new Error("Flight policies and trajectory panels require each other");
  }
  if (ALL_QUERY_POLICY_IDS.includes(policyId) !== (config.taskStream.recognition !== undefined)) {
    throw new Error("Neighbor query policies and recognition panels require each other");
  }
  if (QUERY_POLICY_IDS.includes(policyId) && (config.taskStream.deadlineTicks !== 3
      || config.taskStream.recognition?.deadlines !== undefined)) {
    throw new Error("Original recognition policies require three ticks");
  }
  if (QUEUE_POLICY_IDS.includes(policyId) && (config.randomization !== "paired-v2" || config.agents !== 16)) {
    throw new Error("Queue policies require paired-v2 with 16 agents");
  }
  const mode = options.mode ?? "logical";
  if (mode === "cognitive") {
    if (config.randomization) throw new Error("Paired randomization requires logical mode");
    assertValidCognitionId(options.cognitionId as string);
  } else if (options.cognitionId !== undefined) {
    throw new Error("A logical run manifest must not carry a cognitionId");
  }
  const configHash = hashValue(config);
  // The implementation is hashed into the run id, so a cognitive run can never
  // collide with the logical run that shares its seed and config — nor with a
  // cognitive run that consulted a different model or consultation budget.
  const implementation = {
    engineVersion: mode === "cognitive" ? LAB_COGNITIVE_ENGINE_VERSION : logicalEngineVersion(config),
    mode,
    policyId,
    taskGeneratorId: LAB_TASK_GENERATOR_ID,
    ...(options.cognitionId === undefined ? {} : { cognitionId: options.cognitionId }),
  };
  return {
    schemaVersion: config.schemaVersion,
    experimentId: config.experimentId,
    ...implementation,
    runId: deterministicId(
      "run",
      config.experimentId,
      universeId,
      config.seed,
      configHash,
      hashValue(implementation),
    ).replace(":", "-"),
    universeId,
    seed: config.seed,
    configHash,
  };
}

export function populationSeed(baseSeed: string, universeId: string): string {
  if (!baseSeed) throw new Error("Population seed must not be empty");
  if (!/^U[0-9]{4,8}$/.test(universeId)) throw new Error("Invalid population universe id");
  return deterministicId("seed", baseSeed, universeId);
}
