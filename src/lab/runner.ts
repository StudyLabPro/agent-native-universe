#!/usr/bin/env node
import { constants } from "node:fs";
import { isUtf8 } from "node:buffer";
import { lstat, open, type FileHandle } from "node:fs/promises";
import type { Server } from "node:http";
import { parse, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EvidenceStore } from "./artifacts.js";
import { createLogicalPolicyById, zeroCostConfig } from "./baselines.js";
import { hashValue } from "./canonical.js";
import { deterministicId } from "./ids.js";
import {
  BASELINE_CENTRAL_DISPATCH_ID,
  BASELINE_FIXED_ROLES_ID,
  BASELINE_NO_LINKS_ID,
} from "./manifest.js";
import { analysePopulation } from "./pareto.js";
import { canonicalJson } from "./canonical.js";
import { loadGenesisConfig, validateGenesisConfig } from "./config.js";
import {
  attestRunEvidence,
  verifyRunEvidenceAttestation,
} from "./evidence-attestation.js";
import { LlmRouter, OpenAICompatibleProvider, assertRequestOverrides } from "../v1/economy-llm.js";
import type { JsonObject } from "../core/types.js";
import { LlmCognition, type CognitionPort } from "./cognition.js";
import { GenesisRunPausedError, runGenesis } from "./genesis.js";
import {
  LiveCognition,
  assertLiveTiersSpec,
  type LiveTiersSpec,
} from "./live/live-cognition.js";
import { LLM_GATEWAY_FATAL_EXIT_CODE, LlmGateway, type LlmGatewayMeteringFailureMode } from "./gateway.js";
import { startObserverServer } from "./observer.js";
import {
  MAX_POPULATION_PARALLELISM,
  MAX_POPULATION_UNIVERSES,
  PopulationRunPausedError,
  runPopulation,
} from "./population.js";
import { assertMatchedExposures } from "./randomization.js";
import { ReplayEngine } from "./replay.js";
import { LIVE_UNIVERSE_ID, assertCanaryUniverseId } from "./live/identity.js";
import {
  runLiveEpoch,
  type LiveUniverseOptions,
} from "./live/epoch.js";
import {
  LiveSupervisor,
  LIVE_DEFAULT_OUTAGE_TICKS,
  LIVE_DEFAULT_PROBE_INTERVAL_MS,
  type LiveSupervisorOptions,
} from "./live/supervisor.js";
import { FileTaskSource } from "./live/task-source.js";
import { InboxEvaluator, LlmEvaluator } from "./live/evaluator-port.js";
import { FilePressureSource } from "./live/physics-inbox.js";
import type { LogicalPolicy } from "./policy-schedule.js";
import {
  LAB_EXPERIMENT_IDS,
  LAB_LIVE_CANARY_EXPERIMENT_ID,
  LAB_LIVE_EXPERIMENT_ID,
  LAB_SCIENCE_EXPERIMENT_ID,
  LIVE_THINK_TIERS,
  isLabExperimentId,
  type GenesisConfig,
  type LabExperimentId,
  type RunSummary,
} from "./types.js";

const DEFAULT_DATA_DIR = "runs";
const DEFAULT_EXPERIMENT_ID = LAB_SCIENCE_EXPERIMENT_ID;
const DEFAULT_UNIVERSE_ID = "U0001";
const DEFAULT_CANARY_UNIVERSE_ID = "U0901";

/**
 * Per-command experiment allowlist (design §4.A). The scientific instruments
 * (`population`, `baselines`) accept only the scientific identity; the
 * `genesis-1` command additionally accepts the engineering canary, but only
 * on the cognitive cohort path (`--cohort B|C`, arm A); `live` accepts only
 * `genesis-live`; the evidence readers accept every registered identity.
 */
const COMMAND_EXPERIMENTS: Readonly<Record<string, readonly LabExperimentId[]>> = Object.freeze({
  run: [LAB_SCIENCE_EXPERIMENT_ID],
  population: [LAB_SCIENCE_EXPERIMENT_ID],
  baselines: [LAB_SCIENCE_EXPERIMENT_ID],
  "genesis-1": [LAB_SCIENCE_EXPERIMENT_ID, LAB_LIVE_CANARY_EXPERIMENT_ID],
  live: [LAB_LIVE_EXPERIMENT_ID],
  replay: LAB_EXPERIMENT_IDS,
  attest: LAB_EXPERIMENT_IDS,
  "verify-attestation": LAB_EXPERIMENT_IDS,
  serve: LAB_EXPERIMENT_IDS,
});
const DEFAULT_OBSERVER_HOST = "0.0.0.0";
const DEFAULT_OBSERVER_PORT = 3_000;
const MAX_PATH_BYTES = 4_096;
const MAX_CONFIG_BYTES = 1_048_576;
const MAX_SECRET_FILE_BYTES = 4_098;
const MAX_TICKS = 10_000_000;
const MAX_SEED_BYTES = 1_024;
const RESOURCE_KINDS = [
  "credits",
  "llmTokens",
  "computeMs",
  "storageBytes",
  "bandwidthBytes",
] as const;

const RUN_OPTIONS = new Set([
  "agents",
  "checkpoint-every",
  "config",
  "data-dir",
  "experiment",
  "metric-every",
  "parallel",
  "seed",
  "ticks",
  "universes",
]);
const GENESIS_OPTIONS = new Set([
  "agents",
  "arm",
  "cohort",
  "checkpoint-every",
  "config",
  "data-dir",
  "experiment",
  "metric-every",
  "seed",
  "ticks",
  "universe-id",
]);
const BASELINES_OPTIONS = new Set([
  "design",
  "agents",
  "arms",
  "checkpoint-every",
  "config",
  "data-dir",
  "experiment",
  "metric-every",
  "seed",
  "ticks",
]);
const REPLAY_OPTIONS = new Set([
  "data-dir",
  "experiment",
  "run-id",
  "until-tick",
  "universe-id",
]);
const ATTEST_OPTIONS = new Set([
  "data-dir",
  "experiment",
  "run-id",
  "universe-id",
]);
const VERIFY_ATTESTATION_OPTIONS = new Set([
  ...ATTEST_OPTIONS,
  "expected",
]);
const SERVE_OPTIONS = new Set(["auth-token-file", "data-dir", "host", "port"]);
const LIVE_OPTIONS = new Set([
  "accept-parent-engine",
  "config",
  "data-dir",
  "epoch-ticks",
  "epochs",
  "experiment",
  "min-free-bytes",
  "min-tick-ms",
  "no-compaction",
  "outage-ticks",
  "physics-inbox",
  "probe-interval-ms",
  "recover-stale-lease",
  "task-inbox",
  "tiers",
  "universe-id",
  "verdict-inbox",
]);
const GATEWAY_OPTIONS = new Set([
  "audit", "audit-rotate", "api-key-env", "api-key-file", "auth-token-file", "budget-window-ms", "host",
  "max-audit-bytes", "max-in-flight", "max-requests", "max-requests-per-window", "max-response-bytes",
  "max-tokens-per-window", "max-total-tokens", "metering-failure-mode", "models", "port",
  "rate-per-minute", "state-file", "timeout-ms", "upstream",
]);

interface JsonSink {
  write(chunk: string): unknown;
}

export interface LabCliIo {
  stdout: JsonSink;
  stderr: JsonSink;
}

interface ParsedOptions {
  help: boolean;
  values: Map<string, string>;
}

class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

const HELP = {
  usage: "anu lab <command> [options]",
  commands: {
    run: "alias for population",
    "genesis-1": "run one logical Genesis-1 universe",
    baselines: "run the §33 control arms on one seed and compare them",
    population: "run a bounded population of independent universes",
    live: "run the Genesis-Live universe as a chain of attested epochs, under the outage and disk guards",
    replay: "replay one universe from its append-only evidence",
    attest: "create or recover a deterministic final evidence attestation",
    "verify-attestation": "verify evidence and an externally published commitment",
    serve: "serve read-only evidence HTTP endpoints",
    gateway: "run the single controlled LLM egress point (§20)",
  },
  commonRunOptions: {
    "--data-dir": "evidence root (default: ./runs)",
    "--config": "Genesis JSON config path (default: built-in safe config)",
    "--agents": "override initial agent count",
    "--ticks": "override run ticks",
    "--seed": "override deterministic base seed",
  },
  examples: [
    "anu lab genesis-1 --data-dir ./runs --universe-id U0001",
    "anu lab population --data-dir ./runs --universes 32 --parallel 8",
    "anu lab baselines --data-dir ./runs --ticks 200 --arms A,C,D,E,F",
    "anu lab replay --data-dir ./runs --universe-id U0001 [--run-id RUN_ID]",
    "anu lab attest --data-dir ./runs --universe-id U0001 --run-id RUN_ID",
    "anu lab verify-attestation --data-dir ./runs --universe-id U0001 --run-id RUN_ID --expected sha256:HASH",
    "anu lab serve --data-dir ./runs --host 0.0.0.0 --port 3000 [--auth-token-file PATH]",
    "anu lab gateway --upstream https://host/v1 --api-key-file /run/secrets/provider-key --models kimi-k2-6 --max-total-tokens 200000",
    "anu lab live --data-dir /var/lib/anu-live --config ./experiments/genesis-live/config.json --outage-ticks 3 --min-free-bytes 21474836480",
  ],
} as const;

/**
 * Execute a Lab CLI command without terminating the process.
 *
 * This makes the same command surface usable from `anu lab ...`, the dedicated
 * Docker entrypoint and process-level tests. Every emitted line is one JSON
 * object suitable for log collectors.
 */
export async function runLabCli(
  argv: readonly string[],
  partialIo: Partial<LabCliIo> = {},
): Promise<number> {
  const io: LabCliIo = {
    stdout: partialIo.stdout ?? process.stdout,
    stderr: partialIo.stderr ?? process.stderr,
  };
  const command = argv[0];

  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    if (argv.length > 1) {
      return usageFailure(io, command ?? "help", "Help does not accept additional arguments");
    }
    writeJson(io.stdout, { command: "help", status: "ok", ...HELP });
    return 0;
  }

  try {
    switch (command) {
      case "run":
      case "population":
        await executePopulation(command, argv.slice(1), io);
        return 0;
      case "genesis-1":
        await executeGenesis(argv.slice(1), io);
        return 0;
      case "baselines":
        await executeBaselines(argv.slice(1), io);
        return 0;
      case "live":
        await executeLive(argv.slice(1), io);
        return 0;
      case "replay":
        await executeReplay(argv.slice(1), io);
        return 0;
      case "attest":
        await executeAttest(argv.slice(1), io);
        return 0;
      case "verify-attestation":
        await executeVerifyAttestation(argv.slice(1), io);
        return 0;
      case "serve":
        await executeServe(argv.slice(1), io);
        return 0;
      case "gateway":
        await executeGateway(argv.slice(1), io);
        return 0;
      default:
        throw new CliUsageError(`Unknown Lab command: ${command}`);
    }
  } catch (error) {
    const usage = error instanceof CliUsageError;
    writeJson(io.stderr, {
      command,
      status: "error",
      error: {
        code: usage ? "invalid_usage" : "command_failed",
        message: safeErrorMessage(error),
      },
    });
    return usage ? 2 : 1;
  }
}

async function executePopulation(
  invokedCommand: "run" | "population",
  argv: readonly string[],
  io: LabCliIo,
): Promise<void> {
  const options = parseOptions(argv, RUN_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: invokedCommand,
      status: "ok",
      usage: "anu lab population [--data-dir PATH] [--universes N] [--parallel N] [config overrides]",
    });
    return;
  }

  const config = await configuredGenesis(options.values, invokedCommand);
  const runsRoot = optionPath(options.values, "data-dir", DEFAULT_DATA_DIR);
  const universes = optionInteger(
    options.values,
    "universes",
    1,
    1,
    MAX_POPULATION_UNIVERSES,
  );
  const parallel = optionInteger(
    options.values,
    "parallel",
    1,
    1,
    MAX_POPULATION_PARALLELISM,
  );
  const shutdown = installRunAbortController();
  try {
    const population = await runPopulation({
      config,
      runsRoot,
      universes,
      parallel,
      signal: shutdown.signal,
    });
    writeJson(io.stdout, {
      command: invokedCommand,
      mode: "population",
      status: "completed",
      population,
    });
  } catch (error) {
    if (!(error instanceof PopulationRunPausedError)) throw error;
    writeJson(io.stdout, {
      command: invokedCommand,
      mode: "population",
      status: "paused",
      universes: error.universeIds,
    });
  } finally {
    shutdown.cleanup();
  }
}

async function executeGenesis(argv: readonly string[], io: LabCliIo): Promise<void> {
  const options = parseOptions(argv, GENESIS_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: "genesis-1",
      status: "ok",
      usage: "anu lab genesis-1 [--data-dir PATH] [--universe-id U0001] [--cohort A|B|C] [config overrides]",
    });
    return;
  }

  const arm = parseBaselineArm(options.values.get("arm"));
  const config = applyBaselineArm(await configuredGenesis(options.values, "genesis-1"), arm);
  const runsRoot = optionPath(options.values, "data-dir", DEFAULT_DATA_DIR);
  const canary = config.experimentId === LAB_LIVE_CANARY_EXPERIMENT_ID;
  const universeId = optionUniverseId(
    options.values,
    "universe-id",
    canary ? DEFAULT_CANARY_UNIVERSE_ID : DEFAULT_UNIVERSE_ID,
  );
  // The canary is the cognitive cohort path under its own identity: it needs
  // a model (--cohort B|C), it is never a logical arm, and its universes are
  // numbered from U0901 so they can never be mistaken for a population member.
  const cohortOption = options.values.get("cohort");
  if (canary) {
    if (cohortOption === undefined || cohortOption.toUpperCase() === "A") {
      throw new CliUsageError(
        `--experiment ${LAB_LIVE_CANARY_EXPERIMENT_ID} requires --cohort B or C; an engineering canary is never a logical arm`,
      );
    }
    if (arm !== "A") {
      throw new CliUsageError(`--experiment ${LAB_LIVE_CANARY_EXPERIMENT_ID} runs arm A only; control arms stay scientific`);
    }
    try {
      assertCanaryUniverseId(universeId);
    } catch (error) {
      throw new CliUsageError(safeErrorMessage(error));
    }
  }
  const shutdown = installRunAbortController();
  try {
    const cognition = await createCohortCognition(cohortOption);
    if (cognition !== undefined && arm !== "A") {
      throw new CliUsageError("--cohort applies to arm A only; a control arm that thinks with a model is not a control");
    }
    const policy = baselineArmPolicy(arm);
    const summary = await runGenesis({
      config,
      runsRoot,
      universeId,
      signal: shutdown.signal,
      ...(cognition === undefined ? {} : { cognition }),
      ...(policy === undefined ? {} : { policy }),
    });
    writeJson(io.stdout, {
      command: "genesis-1",
      status: "completed",
      summary,
    });
  } catch (error) {
    if (error instanceof Error && /does not support deterministic resume/.test(error.message)) {
      // Only a policy without checkpointable RNG state fails closed here now:
      // the manifest-bound neutral policy and any cognitive cohort (its
      // fallback IS the neutral policy) both resume soundly, oracle map
      // included. A fixed-routing baseline (arm D, E or F) has no RNG state
      // to checkpoint in the first place, so it still cannot resume.
      throw new CliUsageError(
        "This run was interrupted earlier and cannot resume (its policy has no "
        + "checkpointable decision state — a fixed-routing baseline arm, typically). "
        + `Delete ${runsRoot}/${config.experimentId}/${universeId}/ and rerun to redo `
        + "the run from genesis under the same deterministic identity.",
      );
    }
    if (!(error instanceof GenesisRunPausedError)) throw error;
    writeJson(io.stdout, {
      command: "genesis-1",
      status: "paused",
      runId: error.runId,
      universeId: error.universeId,
      tick: error.tick,
    });
  } finally {
    shutdown.cleanup();
  }
}

type BaselineArm = "A" | "C" | "D" | "E" | "F";

/**
 * Universe ids are bound to the arm identity, not to the position in the
 * --arms list: `--arms F` and `--arms A,C,F` must produce the same runId for
 * arm F, or reruns of a subset would silently redo full runs as unrelated
 * evidence.
 */
const BASELINE_ARM_UNIVERSES: Record<BaselineArm, string> = {
  A: "U0001",
  C: "U0002",
  D: "U0003",
  E: "U0004",
  F: "U0005",
};

const BASELINE_ARM_DESCRIPTIONS: Record<BaselineArm, string> = {
  A: "self-organizing network (neutral policy)",
  C: "no resource economy (every action cost is zero)",
  D: "no link adaptation (topology actions suppressed)",
  E: "central orchestrator (fixed dispatch, no discovery)",
  F: "preassigned human roles (fixed roles and fixed routing)",
};

function parseBaselineArm(raw: string | undefined): BaselineArm {
  const arm = (raw ?? "A").trim().toUpperCase();
  if (arm === "B") {
    throw new CliUsageError(
      "Arm B (no metaagents) is not applicable: the logical engine has no metaagents to remove",
    );
  }
  if (arm !== "A" && arm !== "C" && arm !== "D" && arm !== "E" && arm !== "F") {
    throw new CliUsageError(`Unknown baseline arm ${raw}; expected A, C, D, E or F`);
  }
  return arm;
}

/** Arm C is a physics change, not a policy: it lives in the config hash. */
function applyBaselineArm(config: GenesisConfig, arm: BaselineArm): GenesisConfig {
  return arm === "C" ? zeroCostConfig(config) : config;
}

function baselineArmPolicy(arm: BaselineArm): LogicalPolicy | undefined {
  switch (arm) {
    case "A":
    case "C":
      return undefined;
    case "D":
      return createLogicalPolicyById(BASELINE_NO_LINKS_ID);
    case "E":
      return createLogicalPolicyById(BASELINE_CENTRAL_DISPATCH_ID);
    case "F":
      return createLogicalPolicyById(BASELINE_FIXED_ROLES_ID);
  }
}

async function executeBaselines(argv: readonly string[], io: LabCliIo): Promise<void> {
  const options = parseOptions(argv, BASELINES_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: "baselines",
      status: "ok",
      usage: "anu lab baselines [--data-dir PATH] [--arms A,C,D,E,F] [--design paired-v2|legacy-v1] [config overrides]",
      arms: BASELINE_ARM_DESCRIPTIONS,
    });
    return;
  }

  const config = await configuredGenesis(options.values, "baselines");
  const design = options.values.get("design") ?? "paired-v2";
  if (design === "paired-v2") config.randomization = design;
  else if (design !== "legacy-v1" || config.randomization !== undefined) {
    throw new CliUsageError("Use --design paired-v2 or legacy-v1 with a compatible config");
  }
  config.taskStream.realizationSeed ??= config.seed;
  validateGenesisConfig(config);
  const runsRoot = optionPath(options.values, "data-dir", DEFAULT_DATA_DIR);
  const arms = parseBaselineArmList(options.values.get("arms"));
  const shutdown = installRunAbortController();
  try {
    const runs: Array<{ arm: BaselineArm; description: string; configHash: string; summary: RunSummary }> = [];
    for (const arm of arms) {
      const armConfig = applyBaselineArm(structuredClone(config), arm);
      const policy = baselineArmPolicy(arm);
      const summary = await runGenesis({
        config: armConfig,
        runsRoot,
        universeId: BASELINE_ARM_UNIVERSES[arm],
        signal: shutdown.signal,
        ...(policy === undefined ? {} : { policy }),
      });
      runs.push({
        arm,
        description: BASELINE_ARM_DESCRIPTIONS[arm],
        configHash: hashValue(armConfig),
        summary,
      });
    }

    const paired = design === "paired-v2";
    if (paired) assertMatchedExposures(runs.map(({ summary }) => summary));
    const comparison = {
      schemaVersion: paired ? 2 : 1,
      design,
      realizationSeed: config.taskStream.realizationSeed,
      caveats: [
        paired
          ? "All arms share one pinned task realization, withdrawals and slot priorities. Policy randomness remains arm-specific."
          : "Legacy arms share a pinned task realization only. Retirements and resolution vary by arm.",
        "One run per arm: differences smaller than seed-to-seed variance are not interpretable. Compare across seeds before concluding.",
        "Arm F verification coverage is bounded by the observation physics: a tick producing more submissions than the public window (64) evicts the overflow before its only verifiable tick.",
      ],
      experimentId: config.experimentId,
      seed: config.seed,
      ticks: config.ticks,
      agents: config.agents,
      arms: runs.map((run) => ({
        arm: run.arm,
        description: run.description,
        universeId: run.summary.universeId,
        runId: run.summary.runId,
        configHash: run.configHash,
        metrics: run.summary.latestMetrics,
        ...(paired ? {
          exposure: run.summary.exposure,
          finalEventHash: run.summary.finalEventHash,
          finalStateHash: run.summary.finalStateHash,
        } : {}),
      })),
      pareto: analysePopulation(runs.map((run) => run.summary)),
    };
    const comparisonId = deterministicId(
      "baselines",
      config.seed,
      hashValue(config),
      arms.join(","),
    ).replace(":", "-");
    const directory = join(runsRoot, config.experimentId, "baselines", comparisonId);
    await mkdir(directory, { recursive: true });
    const path = join(directory, "comparison.json");
    await writeFile(path, canonicalJson(comparison), "utf8");
    writeJson(io.stdout, { command: "baselines", status: "completed", path, comparison });
  } catch (error) {
    if (error instanceof Error && /does not support deterministic resume/.test(error.message)) {
      // A previously interrupted fixed-routing baseline arm (D, E or F) left
      // a durable checkpoint: those policies have no RNG state to checkpoint
      // in the first place, so they still fail closed on resume by design.
      // Arms A and C use the manifest-bound neutral policy and resume fine.
      throw new CliUsageError(
        "A control arm was interrupted earlier and cannot resume "
        + "(fixed-routing baseline policies have no checkpointable decision state). "
        + `Delete that arm's run directory under ${runsRoot}/${config.experimentId}/ `
        + "and rerun to redo the arm from genesis.",
      );
    }
    if (!(error instanceof GenesisRunPausedError)) throw error;
    writeJson(io.stdout, {
      command: "baselines",
      status: "paused",
      runId: error.runId,
      universeId: error.universeId,
      tick: error.tick,
    });
  } finally {
    shutdown.cleanup();
  }
}

function parseBaselineArmList(raw: string | undefined): BaselineArm[] {
  const arms = (raw ?? "A,C,D,E,F")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => parseBaselineArm(part));
  if (arms.length === 0) throw new CliUsageError("--arms must name at least one arm");
  if (new Set(arms).size !== arms.length) throw new CliUsageError("--arms must not repeat an arm");
  return arms;
}

/**
 * Cohort A is the control arm and needs no port: it is the logical engine.
 * B and C need a provider, and refusing to invent one keeps a mislabelled run
 * from being recorded as cognitive evidence.
 */
async function createCohortCognition(raw: string | undefined): Promise<CognitionPort | undefined> {
  if (raw === undefined || raw === "A" || raw === "a") return undefined;
  const cohort = raw.toUpperCase();
  if (cohort !== "B" && cohort !== "C") throw new Error(`Unknown cohort ${raw}; expected A, B or C`);
  const apiKeyFile = process.env.ANU_LLM_API_KEY_FILE;
  if (apiKeyFile !== undefined && process.env.ANU_LLM_API_KEY !== undefined) {
    throw new Error("Set only one of ANU_LLM_API_KEY and ANU_LLM_API_KEY_FILE");
  }
  const apiKey = apiKeyFile === undefined
    ? process.env.ANU_LLM_API_KEY
    : await readSecretFile(safePath(apiKeyFile, "ANU_LLM_API_KEY_FILE"), "LLM API key");
  const baseUrl = process.env.ANU_LLM_BASE_URL;
  const model = process.env.ANU_LLM_MODEL;
  if (!baseUrl || !model) {
    throw new Error(`Cohort ${cohort} requires ANU_LLM_BASE_URL and ANU_LLM_MODEL`);
  }
  // One timeout governs the consultation end to end: the provider's own
  // timeout matches the port's so neither can silently shorten the other.
  const timeoutMs = positiveEnv("ANU_LLM_TIMEOUT_MS", 120_000);
  const router = new LlmRouter();
  router.register(new OpenAICompatibleProvider({
    baseUrl,
    defaultModel: model,
    ...(apiKey === undefined ? {} : { apiKey }),
    timeoutMs,
    cooldownMs: positiveEnv("ANU_LLM_COOLDOWN_MS", 30_000),
  }));
  // A direct provider is identified by its endpoint host. A gateway deployment
  // supplies ANU_LLM_IDENTITY_URL so the manifest binds the gateway's hash of
  // the real upstream rather than the gateway service name.
  const treatmentIdentity = await resolveCognitionTreatmentIdentity(baseUrl, model);
  const requestOverrides = parseRequestOverridesEnv(process.env.ANU_LLM_REQUEST_OVERRIDES);
  return new LlmCognition({
    cohort,
    completion: router,
    model: `${model}@${treatmentIdentity}`,
    agentsPerTick: positiveEnv("ANU_LLM_AGENTS_PER_TICK", 4),
    concurrency: positiveEnv("ANU_LLM_CONCURRENCY", 4),
    maxTokens: positiveEnv("ANU_LLM_MAX_TOKENS", 2_048),
    timeoutMs,
    contentByteBudget: positiveEnv("ANU_LLM_CONTENT_BYTE_BUDGET", 65_536),
    ...(requestOverrides === undefined ? {} : { requestOverrides }),
  });
}

/**
 * Builds the Genesis-Live cognition port from environment configuration
 * (design §4.D; phase L1b). Mirrors `createCohortCognition`'s wiring pattern
 * — same secret handling, same gateway-identity resolution — but for the
 * live tiers rather than a single cohort model. `ANU_LIVE_TIERS` absent means
 * this build is not configured for a live consultation loop; the caller
 * decides what that means (phase L3's `live` command is not implemented in
 * this build regardless, so this function exists to be called from there,
 * not from anywhere reachable today).
 *
 * One `LlmRouter` carries all three tiers' providers, each tagged with its
 * own `tier:<name>` capability so `LiveCognition` can require exactly one of
 * them per consultation (see `live-cognition.ts`'s module doc) — the "one
 * LlmRouter, three deployments" wiring the design calls for, without letting
 * an unhealthy tier's circuit silently reroute a consultation to a different
 * model.
 */
export async function createLiveCognition(tiersJson?: string): Promise<LiveCognition | undefined> {
  const raw = tiersJson ?? process.env.ANU_LIVE_TIERS;
  if (raw === undefined) return undefined;
  const tiers = parseLiveTiersEnv(raw);

  const apiKeyFile = process.env.ANU_LLM_API_KEY_FILE;
  if (apiKeyFile !== undefined && process.env.ANU_LLM_API_KEY !== undefined) {
    throw new Error("Set only one of ANU_LLM_API_KEY and ANU_LLM_API_KEY_FILE");
  }
  const apiKey = apiKeyFile === undefined
    ? process.env.ANU_LLM_API_KEY
    : await readSecretFile(safePath(apiKeyFile, "ANU_LLM_API_KEY_FILE"), "LLM API key");
  const baseUrl = process.env.ANU_LLM_BASE_URL;
  if (!baseUrl) throw new Error("Live cognition requires ANU_LLM_BASE_URL");

  const router = new LlmRouter();
  for (const tier of LIVE_THINK_TIERS) {
    const config = tiers[tier];
    router.register(new OpenAICompatibleProvider({
      baseUrl,
      defaultModel: config.model,
      ...(apiKey === undefined ? {} : { apiKey }),
      timeoutMs: config.timeoutMs,
      cooldownMs: positiveEnv("ANU_LLM_COOLDOWN_MS", 30_000),
      id: `live-${tier}`,
      capabilities: ["chat", "json", `tier:${tier}`],
    }));
  }

  // The three tiers share one gateway; each model's identity resolution also
  // confirms the gateway allows that specific model.
  let gatewayIdentity: string | undefined;
  for (const tier of LIVE_THINK_TIERS) {
    const identity = await resolveCognitionTreatmentIdentity(baseUrl, tiers[tier].model);
    if (gatewayIdentity === undefined) gatewayIdentity = identity;
    else if (gatewayIdentity !== identity) {
      throw new Error("Live cognition tiers resolved to different gateway identities");
    }
  }

  return new LiveCognition({
    completion: router,
    tiers,
    gatewayIdentity: gatewayIdentity!,
    contentByteBudget: positiveEnv("ANU_LLM_CONTENT_BYTE_BUDGET", 65_536),
  });
}

/**
 * `ANU_LIVE_TIERS` is a JSON object `{fast,standard,deliberate}`, each with
 * `model`, `maxTokens`, `timeoutMs`, `concurrency`, `pricePpm` and an
 * optional `requestOverrides` (the same `ANU_LLM_REQUEST_OVERRIDES` shape,
 * per tier — e.g. `{"reasoning_effort":"low"}` for `gpt-oss-120b`). Validated
 * by `assertLiveTiersSpec` in `live-cognition.ts`, the same function the port
 * itself validates its `tiers` option with, so the CLI and the port can never
 * disagree about what is acceptable.
 */
function parseLiveTiersEnv(raw: string): LiveTiersSpec {
  if (Buffer.byteLength(raw, "utf8") > 16_384) {
    throw new Error("ANU_LIVE_TIERS must not exceed 16384 bytes");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("ANU_LIVE_TIERS must be a JSON object");
  }
  try {
    return assertLiveTiersSpec(parsed);
  } catch (error) {
    throw new Error(`ANU_LIVE_TIERS: ${safeErrorMessage(error)}`);
  }
}

/**
 * `ANU_LLM_REQUEST_OVERRIDES` is a JSON object merged into every completion
 * request (e.g. `{"reasoning_effort":"low"}`). It is hashed into the cognition
 * id by the port, so it can never change what a model contributes without
 * changing the run identity.
 */
function parseRequestOverridesEnv(raw: string | undefined): JsonObject | undefined {
  if (raw === undefined) return undefined;
  if (Buffer.byteLength(raw, "utf8") > 4_096) {
    throw new Error("ANU_LLM_REQUEST_OVERRIDES must not exceed 4096 bytes");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("ANU_LLM_REQUEST_OVERRIDES must be a JSON object");
  }
  let overrides: JsonObject;
  try {
    overrides = assertRequestOverrides(parsed);
  } catch (error) {
    throw new Error(`ANU_LLM_REQUEST_OVERRIDES: ${safeErrorMessage(error)}`);
  }
  return Object.keys(overrides).length === 0 ? undefined : overrides;
}

async function resolveCognitionTreatmentIdentity(baseUrl: string, model: string): Promise<string> {
  const explicit = process.env.ANU_LLM_TREATMENT_ID;
  const identityUrl = process.env.ANU_LLM_IDENTITY_URL;
  if (explicit !== undefined && identityUrl !== undefined) {
    throw new Error("Set only one of ANU_LLM_TREATMENT_ID and ANU_LLM_IDENTITY_URL");
  }
  if (explicit !== undefined) return explicit;
  if (identityUrl === undefined) return new URL(baseUrl).host;

  const providerUrl = new URL(baseUrl);
  const configuredIdentityUrl = new URL(identityUrl);
  if (configuredIdentityUrl.origin !== providerUrl.origin) {
    throw new Error("ANU_LLM_IDENTITY_URL must have the same origin as ANU_LLM_BASE_URL");
  }
  const response = await fetch(configuredIdentityUrl, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`LLM gateway identity returned HTTP ${response.status}`);
  const text = await readBoundedIdentityResponse(response, 4_096);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("LLM gateway identity response is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("LLM gateway identity response is invalid");
  }
  const identity = parsed as { schemaVersion?: unknown; id?: unknown; models?: unknown };
  if (
    identity.schemaVersion !== 1
    || typeof identity.id !== "string"
    || !/^gateway-v1-[a-f0-9]{32}$/.test(identity.id)
  ) {
    throw new Error("LLM gateway identity response is invalid");
  }
  if (
    identity.models !== "any"
    && (!Array.isArray(identity.models)
      || !identity.models.every((candidate) => typeof candidate === "string")
      || !identity.models.includes(model))
  ) {
    throw new Error(`LLM gateway identity does not allow model ${model}`);
  }
  return identity.id;
}

async function readBoundedIdentityResponse(response: Response, limit: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.length;
      if (total > limit) {
        await reader.cancel();
        throw new Error("LLM gateway identity response is too large");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function positiveEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

/**
 * `anu lab live` — the Genesis-Live supervisor (design §4.H, phase L3c).
 *
 * The command owns no engine of its own. It resolves the universe's physics,
 * the cognition port, the three recorded-input ports and the two guards, then
 * hands them to `runLiveEpoch` and reports each epoch as one JSON line. The
 * epoch spine, the boundary and the chain are `src/lab/live/epoch.ts`; the
 * guards are `src/lab/live/supervisor.ts`.
 *
 * Two surfaces configure it, and they mean different things:
 *
 *  - **the config** (`--config`, `experiments/genesis-live/config.json`) is
 *    the universe's *physics*. Every value in it is hashed into `configHash`
 *    and therefore into every epoch's `runId`. Changing one starts a
 *    differently-identified chain.
 *  - **the flags and `ANU_LIVE_*`** are *deployment*: which provider, which
 *    inbox files, how patient the guards are. None of them is hashed, and none
 *    of them may change what an epoch's evidence says. The one exception is
 *    documented as such: the tier a model is consulted at is chosen from
 *    `ANU_LIVE_TIERS` and is recorded as an input, exactly like the answer.
 *
 * Without `--epochs` the universe runs until SIGINT/SIGTERM, which pauses it
 * at a tick boundary — the shape a `restart: unless-stopped` container needs.
 */
async function executeLive(argv: readonly string[], io: LabCliIo): Promise<void> {
  const options = parseOptions(argv, LIVE_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: "live",
      status: "ok",
      usage: `anu lab live [--data-dir PATH] [--experiment ${LAB_LIVE_EXPERIMENT_ID}] [--universe-id ${LIVE_UNIVERSE_ID}]`
        + " [--config PATH] [--epoch-ticks N] [--epochs N] [--tiers PATH]"
        + " [--task-inbox PATH] [--verdict-inbox PATH] [--physics-inbox PATH]"
        + " [--outage-ticks N] [--min-free-bytes N] [--probe-interval-ms N] [--min-tick-ms N]"
        + " [--recover-stale-lease true] [--accept-parent-engine VERSION] [--no-compaction true]",
      options: {
        "--data-dir": "evidence root; the universe lives at <data-dir>/genesis-live/<universe-id>/ (default: ./runs)",
        "--experiment": `only ${LAB_LIVE_EXPERIMENT_ID}; the scientific track and the canary are refused`,
        "--universe-id": `universe of this chain (default: ${LIVE_UNIVERSE_ID})`,
        "--config": "universe physics in epoch-0 shape (default: the built-in safe config is NOT live; supply experiments/genesis-live/config.json)",
        "--epoch-ticks": "override live.epochTicks; part of configHash, so it changes the identity of every epoch",
        "--epochs": "stop after this many epochs (default: run until SIGINT/SIGTERM pauses at a tick boundary)",
        "--tiers": `JSON file in ${"ANU_LIVE_TIERS"} shape; without it the tiers come from ${"ANU_LIVE_TIERS"} itself`,
        "--task-inbox": "recorded external work (tasks/inbox.jsonl); requires a grader",
        "--verdict-inbox": "recorded verdicts (verdicts/inbox.jsonl); the alternative to a grader model",
        "--physics-inbox": "recorded operator physics (physics/inbox.jsonl); pressures only, never addressed to an agent",
        "--outage-ticks": `consecutive ticks with no consulted answer before the universe pauses at a tick boundary (default: ${LIVE_DEFAULT_OUTAGE_TICKS}; 0 disables)`,
        "--min-free-bytes": "free bytes of the evidence volume below which the universe pauses (default: 0, the guard is off)",
        "--probe-interval-ms": `milliseconds between recovery probes while paused (default: ${LIVE_DEFAULT_PROBE_INTERVAL_MS})`,
        "--min-tick-ms": "pacing: at most one tick per this many milliseconds of real time (default: 0, unpaced); never enters the evidence",
        "--recover-stale-lease": "take over a writer lease this process can prove stale (a crashed epoch)",
        "--accept-parent-engine": "continue a chain whose parent epoch was produced by this engine version",
        "--no-compaction": "inherit a parent's final state verbatim instead of compacting it with the archive windows",
      },
      environment: {
        ANU_LIVE_TIERS: "JSON {fast,standard,deliberate} of {model,maxTokens,timeoutMs,concurrency,pricePpm}; required — a live epoch has no unsteered fallback",
        ANU_LLM_BASE_URL: "the gateway; the universe never holds a provider key",
        ANU_LLM_API_KEY_FILE: "or ANU_LLM_API_KEY, when the gateway itself demands a bearer",
        ANU_LLM_IDENTITY_URL: "gateway identity endpoint; its hash, not the service name, enters cognitionId",
        ANU_LIVE_GRADER_MODEL: "grader model for recorded external work, consulted through the same gateway",
        ANU_LIVE_TASK_INBOX: "default for --task-inbox",
        ANU_LIVE_VERDICT_INBOX: "default for --verdict-inbox",
        ANU_LIVE_PHYSICS_INBOX: "default for --physics-inbox",
        ANU_LIVE_OUTAGE_TICKS: "default for --outage-ticks",
        ANU_LIVE_MIN_FREE_BYTES: "default for --min-free-bytes",
        ANU_LIVE_PROBE_INTERVAL_MS: "default for --probe-interval-ms",
        ANU_LIVE_MIN_TICK_MS: "default for --min-tick-ms",
      },
      notes: [
        `Only experiment ${LAB_LIVE_EXPERIMENT_ID} may run live; the scientific track and the canary are refused.`,
        "A guard that trips pauses the universe at the next tick boundary, never mid-tick: the tick finishes, its"
        + " checkpoint reaches disk, and nothing at all is committed while the pause lasts.",
        "The guards observe free space and provider health outside the world. Nothing they observe enters the"
        + " evidence, and a paused-and-resumed epoch writes what an uninterrupted one would have written.",
      ],
    });
    return;
  }

  const requested = options.values.get("experiment") ?? LAB_LIVE_EXPERIMENT_ID;
  assertExperimentAllowed("live", requested);
  const configPath = options.values.get("config");
  if (configPath === undefined) {
    throw new CliUsageError(
      `anu lab live requires --config: the built-in config is ${LAB_SCIENCE_EXPERIMENT_ID},`
      + " and a live universe's physics are its identity (experiments/genesis-live/config.json)",
    );
  }
  const config = await configuredGenesis(options.values, "live");
  assertExperimentAllowed("live", config.experimentId);
  const dataRoot = optionPath(options.values, "data-dir", DEFAULT_DATA_DIR);
  const universeId = optionUniverseId(options.values, "universe-id", LIVE_UNIVERSE_ID);
  const epochTicks = optionalInteger(options.values, "epoch-ticks", 1, MAX_TICKS);
  if (epochTicks !== undefined) config.live = { ...config.live!, epochTicks };
  const epochs = optionalInteger(options.values, "epochs", 1, MAX_LIVE_EPOCHS);
  // Deployment values are parsed before anything reaches a provider or the
  // disk, so a mistyped guard is a usage error and not a half-started epoch.
  const outageTicks = optionalInteger(options.values, "outage-ticks", 0, MAX_TICKS)
    ?? environmentInteger("ANU_LIVE_OUTAGE_TICKS", LIVE_DEFAULT_OUTAGE_TICKS, 0);
  const minFreeBytes = optionalInteger(options.values, "min-free-bytes", 0, Number.MAX_SAFE_INTEGER)
    ?? environmentInteger("ANU_LIVE_MIN_FREE_BYTES", 0, 0);
  const probeIntervalMs = optionalInteger(options.values, "probe-interval-ms", 1, MAX_PROBE_INTERVAL_MS)
    ?? environmentInteger("ANU_LIVE_PROBE_INTERVAL_MS", LIVE_DEFAULT_PROBE_INTERVAL_MS, 1);
  const minTickMs = optionalInteger(options.values, "min-tick-ms", 0, MAX_PROBE_INTERVAL_MS)
    ?? environmentInteger("ANU_LIVE_MIN_TICK_MS", 0, 0);
  const compaction = optionFlag(options.values, "no-compaction") ? "none" : "windows";
  const recoverStaleLease = optionFlag(options.values, "recover-stale-lease");

  const cognition = await createLiveCognition(await optionalTiersJson(options.values));
  if (cognition === undefined) {
    throw new CliUsageError(
      "anu lab live requires the live tiers: set ANU_LIVE_TIERS or pass --tiers PATH."
      + " A live epoch is steered by a model at every tick; there is no unsteered live run.",
    );
  }
  const taskInbox = optionalInboxPath(options.values, "task-inbox", "ANU_LIVE_TASK_INBOX");
  const verdictInbox = optionalInboxPath(options.values, "verdict-inbox", "ANU_LIVE_VERDICT_INBOX");
  const physicsInbox = optionalInboxPath(options.values, "physics-inbox", "ANU_LIVE_PHYSICS_INBOX");
  const evaluator = verdictInbox !== undefined
    ? new InboxEvaluator(verdictInbox)
    : await createLiveEvaluator();
  if (taskInbox !== undefined && evaluator === undefined) {
    throw new CliUsageError(
      "Recorded external work has no oracle: pass --verdict-inbox or set ANU_LIVE_GRADER_MODEL",
    );
  }

  const shutdown = installRunAbortController();
  const universeOptions: LiveUniverseOptions = {
    dataRoot,
    universeId,
    config,
    cognition,
    signal: shutdown.signal,
    archive: { compaction },
    supervisor: {
      outageTicks,
      minFreeBytes,
      probeIntervalMs,
      minTickMs,
      onPause: (pause) => writeJson(io.stdout, {
        command: "live", status: "paused", universeId, ...pause,
      }),
      onResume: (pause) => writeJson(io.stdout, {
        command: "live", status: "resumed", universeId, reason: pause.reason,
      }),
    },
    ...(taskInbox === undefined ? {} : { taskSource: new FileTaskSource(taskInbox) }),
    ...(evaluator === undefined ? {} : { evaluator }),
    ...(physicsInbox === undefined ? {} : { pressureSource: new FilePressureSource(physicsInbox) }),
    ...(recoverStaleLease ? { recoverStaleLease: true } : {}),
    ...(options.values.has("accept-parent-engine")
      ? { acceptParentEngine: options.values.get("accept-parent-engine")! }
      : {}),
  };

  // One supervisor for the whole life of this process: the outage clock and the
  // disk floor belong to the deployment, not to an epoch.
  const supervisor = new LiveSupervisor(dataRoot, universeOptions.supervisor as LiveSupervisorOptions);
  const shared: LiveUniverseOptions = { ...universeOptions, supervisor };
  try {
    for (let index = 0; epochs === undefined || index < epochs; index += 1) {
      if (shutdown.signal.aborted) break;
      const result = await runLiveEpoch(shared);
      writeJson(io.stdout, {
        command: "live",
        status: "epoch",
        universeId,
        epoch: result.epoch,
        runId: result.runId,
        startTick: result.startTick,
        ticks: result.ticks,
        events: result.summary.events,
        commitment: result.link.commitment,
      });
    }
    writeJson(io.stdout, { command: "live", status: "stopped", universeId });
  } catch (error) {
    if (!(error instanceof GenesisRunPausedError)) throw error;
    writeJson(io.stdout, {
      command: "live",
      status: "paused",
      universeId,
      reason: "signal",
      runId: error.runId,
      tick: error.tick,
    });
  } finally {
    shutdown.cleanup();
  }
}

const MAX_LIVE_EPOCHS = 1_000_000;
const MAX_PROBE_INTERVAL_MS = 86_400_000;

/** `--tiers PATH`, read as the JSON `ANU_LIVE_TIERS` would have carried. */
async function optionalTiersJson(values: ReadonlyMap<string, string>): Promise<string | undefined> {
  const path = values.get("tiers");
  if (path === undefined) return undefined;
  return readSecretFile(safePath(path, "tiers"), "live tiers");
}

function optionalInboxPath(
  values: ReadonlyMap<string, string>,
  name: string,
  environmentName: string,
): string | undefined {
  const raw = values.get(name) ?? process.env[environmentName];
  if (raw === undefined) return undefined;
  return safePath(raw, name);
}

/** A boolean flag in this CLI's `--name true` shape. */
function optionFlag(values: ReadonlyMap<string, string>, name: string): boolean {
  const raw = values.get(name);
  if (raw === undefined) return false;
  if (raw !== "true" && raw !== "false") throw new CliUsageError(`--${name} must be true or false`);
  return raw === "true";
}

function environmentInteger(name: string, fallback: number, minimum: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) throw new CliUsageError(`${name} must be an integer`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new CliUsageError(`${name} must be at least ${minimum}`);
  }
  return parsed;
}

/**
 * The grader of recorded external work, through the same gateway the cognition
 * tiers use — one egress, one budget, one audit. Absent unless
 * `ANU_LIVE_GRADER_MODEL` names a model, in which case an epoch grades only
 * calibration work and names the hidden oracle as its evaluator.
 */
export async function createLiveEvaluator(): Promise<LlmEvaluator | undefined> {
  const model = process.env.ANU_LIVE_GRADER_MODEL;
  if (model === undefined) return undefined;
  const baseUrl = process.env.ANU_LLM_BASE_URL;
  if (!baseUrl) throw new Error("A live grader requires ANU_LLM_BASE_URL");
  const apiKeyFile = process.env.ANU_LLM_API_KEY_FILE;
  if (apiKeyFile !== undefined && process.env.ANU_LLM_API_KEY !== undefined) {
    throw new Error("Set only one of ANU_LLM_API_KEY and ANU_LLM_API_KEY_FILE");
  }
  const apiKey = apiKeyFile === undefined
    ? process.env.ANU_LLM_API_KEY
    : await readSecretFile(safePath(apiKeyFile, "ANU_LLM_API_KEY_FILE"), "LLM API key");
  const router = new LlmRouter();
  router.register(new OpenAICompatibleProvider({
    baseUrl,
    defaultModel: model,
    ...(apiKey === undefined ? {} : { apiKey }),
    timeoutMs: positiveEnv("ANU_LIVE_GRADER_TIMEOUT_MS", 120_000),
    cooldownMs: positiveEnv("ANU_LLM_COOLDOWN_MS", 30_000),
    id: "live-grader",
    capabilities: ["chat", "json", "grader"],
  }));
  return new LlmEvaluator({
    completion: router,
    model,
    maxTokens: positiveEnv("ANU_LIVE_GRADER_MAX_TOKENS", 512),
  });
}

function assertExperimentAllowed(command: string, experimentId: string): void {
  if (!isLabExperimentId(experimentId)) {
    throw new CliUsageError(
      `Unsupported experiment: ${experimentId}; registered experiments are ${LAB_EXPERIMENT_IDS.join(", ")}`,
    );
  }
  const allowed = COMMAND_EXPERIMENTS[command];
  if (allowed === undefined || !allowed.includes(experimentId)) {
    throw new CliUsageError(
      `Experiment ${experimentId} is not allowed for ${command}; allowed: ${(allowed ?? []).join(", ")}`,
    );
  }
}

async function executeReplay(argv: readonly string[], io: LabCliIo): Promise<void> {
  const options = parseOptions(argv, REPLAY_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: "replay",
      status: "ok",
      usage: "anu lab replay [--data-dir PATH] [--experiment genesis-1] [--universe-id U0001] [--run-id RUN_ID] [--until-tick N]",
    });
    return;
  }

  const runsRoot = optionPath(options.values, "data-dir", DEFAULT_DATA_DIR);
  const experimentId = optionExperiment(options.values);
  const universeId = optionUniverseId(options.values, "universe-id", DEFAULT_UNIVERSE_ID);
  const runId = optionalRunId(options.values);
  const untilTick = optionalInteger(options.values, "until-tick", 0, MAX_TICKS);
  const evidence = await EvidenceStore.openExisting(runsRoot, experimentId, universeId, runId);
  const manifest = await evidence.readManifest();
  const config = await evidence.readConfig();
  const replay = await ReplayEngine.replayFile(evidence.eventsPath, manifest, config, untilTick);
  writeJson(io.stdout, {
    command: "replay",
    status: "completed",
    manifest,
    replay,
  });
}

async function executeAttest(argv: readonly string[], io: LabCliIo): Promise<void> {
  const options = parseOptions(argv, ATTEST_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: "attest",
      status: "ok",
      usage: "anu lab attest [--data-dir PATH] [--experiment genesis-1] [--universe-id U0001] [--run-id RUN_ID]",
    });
    return;
  }

  const evidence = await openSelectedEvidence(options.values);
  const attestation = await attestRunEvidence(evidence);
  writeJson(io.stdout, {
    command: "attest",
    status: "completed",
    attestation,
  });
}

async function executeVerifyAttestation(argv: readonly string[], io: LabCliIo): Promise<void> {
  const options = parseOptions(argv, VERIFY_ATTESTATION_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: "verify-attestation",
      status: "ok",
      usage: "anu lab verify-attestation [--data-dir PATH] [--experiment genesis-1] [--universe-id U0001] [--run-id RUN_ID] --expected sha256:HASH",
    });
    return;
  }

  const expected = requiredSha256Commitment(options.values, "expected");
  const evidence = await openSelectedEvidence(options.values);
  const attestation = await verifyRunEvidenceAttestation(evidence, expected);
  writeJson(io.stdout, {
    command: "verify-attestation",
    status: "verified",
    attestation,
  });
}

async function openSelectedEvidence(
  options: ReadonlyMap<string, string>,
): Promise<EvidenceStore> {
  const runsRoot = optionPath(options, "data-dir", DEFAULT_DATA_DIR);
  const experimentId = optionExperiment(options);
  const universeId = optionUniverseId(options, "universe-id", DEFAULT_UNIVERSE_ID);
  const runId = optionalRunId(options);
  return EvidenceStore.openExisting(runsRoot, experimentId, universeId, runId);
}

async function executeServe(argv: readonly string[], io: LabCliIo): Promise<void> {
  const options = parseOptions(argv, SERVE_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: "serve",
      status: "ok",
      usage: "anu lab serve [--data-dir PATH] [--host HOST] [--port 0..65535] [--auth-token-file PATH]",
    });
    return;
  }

  const dataDir = optionPath(options.values, "data-dir", DEFAULT_DATA_DIR);
  const host = optionHost(options.values.get("host") ?? DEFAULT_OBSERVER_HOST);
  const port = optionInteger(options.values, "port", DEFAULT_OBSERVER_PORT, 0, 65_535);
  const authTokenFile = options.values.get("auth-token-file");
  const authToken = authTokenFile === undefined
    ? undefined
    : await readSecretFile(safePath(authTokenFile, "auth-token-file"), "Observer authentication token");
  const server = await startObserverServer({
    dataDir,
    host,
    port,
    ...(authToken === undefined ? {} : { authToken }),
  });
  const address = server.address();
  const boundPort = address !== null && typeof address === "object" ? address.port : port;
  installObserverShutdown(server, io);
  writeJson(io.stdout, {
    command: "serve",
    status: "listening",
    authentication: authToken === undefined ? "none" : "bearer",
    host,
    port: boundPort,
  });
}

async function readSecretFile(path: string, label: string): Promise<string> {
  let file: FileHandle | undefined;
  let secretBytes: Buffer | undefined;
  try {
    const pathInfo = await lstat(path);
    if (!pathInfo.isFile() || pathInfo.isSymbolicLink()) throw new Error("invalid");
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_SECRET_FILE_BYTES) throw new Error("invalid");

    const bytes = Buffer.alloc(MAX_SECRET_FILE_BYTES + 1);
    secretBytes = bytes;
    let offset = 0;
    while (offset <= MAX_SECRET_FILE_BYTES) {
      const result = await file.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    if (offset > MAX_SECRET_FILE_BYTES) throw new Error("invalid");
    const content = bytes.subarray(0, offset);
    if (!isUtf8(content)) throw new Error("invalid");

    let token = content.toString("utf8");
    if (token.endsWith("\r\n")) token = token.slice(0, -2);
    else if (token.endsWith("\n")) token = token.slice(0, -1);
    if (token.length === 0) throw new Error("invalid");
    return token;
  } catch {
    throw new Error(`${label} file could not be read or is invalid`);
  } finally {
    secretBytes?.fill(0);
    await file?.close().catch(() => undefined);
  }
}

async function configuredGenesis(
  options: ReadonlyMap<string, string>,
  command: string,
): Promise<GenesisConfig> {
  const configPath = options.get("config");
  if (configPath !== undefined) await validateConfigPath(safePath(configPath, "config"));
  const config = await loadGenesisConfig(
    configPath === undefined ? undefined : safePath(configPath, "config"),
  );

  const requestedExperiment = options.get("experiment");
  if (requestedExperiment !== undefined) {
    assertExperimentAllowed(command, requestedExperiment);
    if (requestedExperiment !== config.experimentId) {
      // The canary borrows the genesis-1 physics under its own identity, so
      // the built-in (or any genesis-1) config may be relabelled for it. Every
      // other mismatch stays a refusal: an identity is never guessed.
      const canaryRelabel = command === "genesis-1"
        && config.experimentId === LAB_SCIENCE_EXPERIMENT_ID
        && requestedExperiment === LAB_LIVE_CANARY_EXPERIMENT_ID;
      if (!canaryRelabel) {
        throw new CliUsageError(
          `--experiment ${requestedExperiment} does not match config experiment ${config.experimentId}`,
        );
      }
      config.experimentId = requestedExperiment;
    }
  }
  assertExperimentAllowed(command, config.experimentId);

  const agents = optionalInteger(options, "agents", 1, 10_000);
  const ticks = optionalInteger(options, "ticks", 1, MAX_TICKS);
  const metricEvery = optionalInteger(options, "metric-every", 1, MAX_TICKS);
  const checkpointEvery = optionalInteger(options, "checkpoint-every", 1, MAX_TICKS);
  const seed = options.get("seed");
  if (agents !== undefined) rebalanceTreasuryForAgents(config, agents);
  if (ticks !== undefined) config.ticks = ticks;
  if (metricEvery !== undefined) config.metricEvery = metricEvery;
  if (checkpointEvery !== undefined) config.checkpointEvery = checkpointEvery;
  if (seed !== undefined) config.seed = safeSeed(seed);
  validateGenesisConfig(config);
  return config;
}

/** Preserve the configured per-universe finite budget across topology overrides. */
function rebalanceTreasuryForAgents(config: GenesisConfig, nextAgents: number): void {
  if (nextAgents === config.agents) return;
  const nextTreasury = structuredClone(config.treasuryResources);

  for (const resource of RESOURCE_KINDS) {
    const initialPerAgent = config.initialResources[resource];
    const currentAllocated = initialPerAgent * config.agents;
    const total = currentAllocated + config.treasuryResources[resource];
    const nextAllocated = initialPerAgent * nextAgents;
    if (
      !Number.isSafeInteger(currentAllocated)
      || !Number.isSafeInteger(total)
      || !Number.isSafeInteger(nextAllocated)
    ) {
      throw new CliUsageError(`--agents makes the ${resource} budget exceed safe integer precision`);
    }
    const remaining = total - nextAllocated;
    if (remaining < 0) {
      throw new CliUsageError(`--agents exceeds the finite ${resource} budget`);
    }
    nextTreasury[resource] = remaining;
  }

  config.agents = nextAgents;
  config.treasuryResources = nextTreasury;
}

function parseOptions(argv: readonly string[], allowed: ReadonlySet<string>): ParsedOptions {
  const values = new Map<string, string>();
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === "--help" || argument === "-h") {
      if (help) throw new CliUsageError("Duplicate --help option");
      help = true;
      continue;
    }
    if (!argument.startsWith("--") || argument === "--") {
      throw new CliUsageError(`Unexpected positional argument: ${argument}`);
    }

    const equals = argument.indexOf("=");
    const name = argument.slice(2, equals < 0 ? undefined : equals);
    if (!allowed.has(name)) throw new CliUsageError(`Unknown option: --${name}`);
    if (values.has(name)) throw new CliUsageError(`Duplicate option: --${name}`);

    let value: string;
    if (equals >= 0) {
      value = argument.slice(equals + 1);
    } else {
      const following = argv[index + 1];
      if (following === undefined || following.startsWith("--")) {
        throw new CliUsageError(`Option --${name} requires a value`);
      }
      value = following;
      index += 1;
    }
    if (value.length === 0) throw new CliUsageError(`Option --${name} requires a non-empty value`);
    values.set(name, value);
  }

  if (help && values.size > 0) {
    throw new CliUsageError("--help cannot be combined with command options");
  }
  return { help, values };
}

function optionPath(
  options: ReadonlyMap<string, string>,
  name: string,
  fallback: string,
): string {
  return safePath(options.get(name) ?? fallback, name);
}

function safePath(value: string, label: string): string {
  if (value.includes("\0") || Buffer.byteLength(value, "utf8") > MAX_PATH_BYTES) {
    throw new CliUsageError(`--${label} is not a safe path`);
  }
  const absolute = resolve(value);
  if (absolute === parse(absolute).root) {
    throw new CliUsageError(`--${label} must not be a filesystem root`);
  }
  return absolute;
}

async function validateConfigPath(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new CliUsageError("--config must identify a regular non-symlink file");
  }
  if (info.size > MAX_CONFIG_BYTES) {
    throw new CliUsageError(`--config exceeds ${MAX_CONFIG_BYTES} bytes`);
  }
}

/** Evidence readers accept every registered identity; an unregistered one is refused. */
function optionExperiment(options: ReadonlyMap<string, string>): string {
  const experiment = options.get("experiment") ?? DEFAULT_EXPERIMENT_ID;
  if (!isLabExperimentId(experiment)) {
    throw new CliUsageError(
      `Unsupported experiment: ${experiment}; registered experiments are ${LAB_EXPERIMENT_IDS.join(", ")}`,
    );
  }
  return experiment;
}

function optionUniverseId(
  options: ReadonlyMap<string, string>,
  name: string,
  fallback: string,
): string {
  const value = options.get(name) ?? fallback;
  if (!/^U[0-9]{4,8}$/.test(value)) {
    throw new CliUsageError(`--${name} must match U0001-style notation`);
  }
  return value;
}

function optionalRunId(options: ReadonlyMap<string, string>): string | undefined {
  const value = options.get("run-id");
  if (value === undefined) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) || value.includes("..")) {
    throw new CliUsageError("--run-id must be a safe evidence run identifier");
  }
  return value;
}

function requiredSha256Commitment(
  options: ReadonlyMap<string, string>,
  name: string,
): string {
  const value = options.get(name);
  if (value === undefined) throw new CliUsageError(`Option --${name} is required`);
  if (!/^sha256:[0-9a-f]{64}$/.test(value)) {
    throw new CliUsageError(`--${name} must be sha256 followed by a lowercase 64-hex digest`);
  }
  return value;
}

function optionInteger(
  options: ReadonlyMap<string, string>,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  return parseInteger(options.get(name), name, minimum, maximum) ?? fallback;
}

function optionalInteger(
  options: ReadonlyMap<string, string>,
  name: string,
  minimum: number,
  maximum: number,
): number | undefined {
  return parseInteger(options.get(name), name, minimum, maximum);
}

function parseInteger(
  value: string | undefined,
  name: string,
  minimum: number,
  maximum: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new CliUsageError(`--${name} must be an integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new CliUsageError(`--${name} must be from ${minimum} through ${maximum}`);
  }
  return parsed;
}

function safeSeed(seed: string): string {
  if (
    seed.trim().length === 0
    || Buffer.byteLength(seed, "utf8") > MAX_SEED_BYTES
    || /[\u0000-\u001f\u007f]/u.test(seed)
  ) {
    throw new CliUsageError("--seed must be a non-empty printable value no longer than 1024 bytes");
  }
  return seed;
}

function optionHost(host: string): string {
  if (
    host.length === 0
    || host.length > 255
    || !/^[A-Za-z0-9.:[\]_-]+$/.test(host)
  ) {
    throw new CliUsageError("--host must be a valid host name or IP address");
  }
  return host;
}

function installRunAbortController(): {
  signal: AbortSignal;
  cleanup(): void;
} {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  return {
    signal: controller.signal,
    cleanup: () => {
      process.off("SIGINT", abort);
      process.off("SIGTERM", abort);
    },
  };
}

async function executeGateway(argv: readonly string[], io: LabCliIo): Promise<void> {
  const options = parseOptions(argv, GATEWAY_OPTIONS);
  if (options.help) {
    writeJson(io.stdout, {
      command: "gateway",
      status: "ok",
      usage: "anu lab gateway --upstream URL [--api-key-file PATH | --api-key-env NAME] "
        + "[--auth-token-file PATH] [--models a,b] [--max-requests N] [--max-total-tokens N] "
        + "[--rate-per-minute N] [--max-in-flight N] [--max-response-bytes N] "
        + "[--audit PATH] [--max-audit-bytes N] [--audit-rotate N] [--state-file PATH] "
        + "[--budget-window-ms N] [--max-tokens-per-window N] [--max-requests-per-window N] "
        + "[--metering-failure-mode latch|exit] [--host HOST] [--port 0..65535] [--timeout-ms N]",
      notes: [
        "The provider credential is read from a no-follow file or from the environment variable named by --api-key-env, never from an argument.",
        "Only POST /v1/chat/completions is forwarded; streaming is refused; the audit log holds metadata, never message content.",
        "--max-total-tokens and --max-tokens-per-window are post-response stop thresholds, not hard billing caps; set the hard financial limit at the provider.",
        "--state-file persists the counters and the budget window across restarts; --audit-rotate keeps N rotated audit files instead of failing closed at --max-audit-bytes.",
        `--metering-failure-mode exit answers the failing request, writes the state file and exits with code ${LLM_GATEWAY_FATAL_EXIT_CODE} so a supervisor can restart the gateway with its budgets intact.`,
      ],
    });
    return;
  }

  const upstream = options.values.get("upstream");
  if (upstream === undefined) throw new CliUsageError("gateway requires --upstream URL");
  const apiKeyFile = options.values.get("api-key-file");
  const apiKeyEnv = options.values.get("api-key-env");
  if (apiKeyFile !== undefined && apiKeyEnv !== undefined) {
    throw new CliUsageError("gateway accepts only one of --api-key-file and --api-key-env");
  }
  const apiKey = apiKeyFile !== undefined
    ? await readSecretFile(safePath(apiKeyFile, "api-key-file"), "Gateway provider API key")
    : apiKeyEnv === undefined ? undefined : process.env[apiKeyEnv];
  if (apiKeyEnv !== undefined && (apiKey === undefined || apiKey.length === 0)) {
    throw new CliUsageError(`gateway: environment variable ${apiKeyEnv} is empty or unset`);
  }
  const authTokenFile = options.values.get("auth-token-file");
  const authToken = authTokenFile === undefined
    ? undefined
    : await readSecretFile(safePath(authTokenFile, "auth-token-file"), "Gateway authentication token");
  const rawModels = options.values.get("models");
  const models = rawModels?.split(",").map((model) => model.trim());
  if (rawModels !== undefined && (models === undefined || models.length === 0 || models.some((model) => model.length === 0))) {
    throw new CliUsageError("--models must contain a comma-separated list of non-empty model names");
  }
  const host = optionHost(options.values.get("host") ?? "127.0.0.1");
  const port = optionInteger(options.values, "port", 8790, 0, 65_535);
  const maxRequests = optionalPositiveInteger(options.values, "max-requests");
  const maxTotalTokens = optionalPositiveInteger(options.values, "max-total-tokens");
  const ratePerMinute = optionalPositiveInteger(options.values, "rate-per-minute");
  const maxInFlight = optionalPositiveInteger(options.values, "max-in-flight");
  const maxResponseBytes = optionalPositiveInteger(options.values, "max-response-bytes");
  const maxAuditBytes = optionalPositiveInteger(options.values, "max-audit-bytes");
  const auditRotate = optionalPositiveInteger(options.values, "audit-rotate");
  const timeoutMs = optionalPositiveInteger(options.values, "timeout-ms");
  const budgetWindowMs = optionalPositiveInteger(options.values, "budget-window-ms");
  const maxTokensPerWindow = optionalPositiveInteger(options.values, "max-tokens-per-window");
  const maxRequestsPerWindow = optionalPositiveInteger(options.values, "max-requests-per-window");
  const audit = options.values.get("audit");
  const stateFileOption = options.values.get("state-file");
  const stateFile = stateFileOption === undefined ? undefined : safePath(stateFileOption, "state-file");
  const rawFailureMode = options.values.get("metering-failure-mode");
  if (rawFailureMode !== undefined && rawFailureMode !== "latch" && rawFailureMode !== "exit") {
    throw new CliUsageError("--metering-failure-mode must be latch or exit");
  }
  const meteringFailureMode: LlmGatewayMeteringFailureMode = rawFailureMode ?? "latch";
  if (auditRotate !== undefined && audit === undefined) {
    throw new CliUsageError("--audit-rotate requires --audit");
  }
  if ((maxTokensPerWindow !== undefined || maxRequestsPerWindow !== undefined) && budgetWindowMs === undefined) {
    throw new CliUsageError("--max-tokens-per-window and --max-requests-per-window require --budget-window-ms");
  }

  let gateway: LlmGateway;
  const onFatal = (reason: string): void => {
    // The failing request has been answered and the state file written. Hand
    // the process to its supervisor with a code that says "retry later", not
    // "misconfigured": a restart continues the persisted budgets.
    writeJson(io.stderr, {
      command: "gateway",
      status: "fatal",
      reason,
      exitCode: LLM_GATEWAY_FATAL_EXIT_CODE,
      ...gateway.stats(),
    });
    const forceTimer = setTimeout(() => process.exit(LLM_GATEWAY_FATAL_EXIT_CODE), 10_000);
    forceTimer.unref();
    void gateway.close().finally(() => process.exit(LLM_GATEWAY_FATAL_EXIT_CODE));
  };
  try {
    gateway = new LlmGateway({
      upstreamUrl: upstream,
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(authToken === undefined ? {} : { authToken }),
      ...(models === undefined ? {} : { allowedModels: models }),
      ...(maxRequests === undefined ? {} : { maxRequests }),
      ...(maxTotalTokens === undefined ? {} : { maxTotalTokens }),
      ...(ratePerMinute === undefined ? {} : { ratePerMinute }),
      ...(maxInFlight === undefined ? {} : { maxInFlight }),
      ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
      ...(maxAuditBytes === undefined ? {} : { maxAuditBytes }),
      ...(auditRotate === undefined ? {} : { auditRotate }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(audit === undefined ? {} : { auditPath: safePath(audit, "audit") }),
      ...(stateFile === undefined ? {} : { stateFile }),
      ...(budgetWindowMs === undefined ? {} : { budgetWindowMs }),
      ...(maxTokensPerWindow === undefined ? {} : { maxTokensPerWindow }),
      ...(maxRequestsPerWindow === undefined ? {} : { maxRequestsPerWindow }),
      meteringFailureMode,
      ...(meteringFailureMode === "exit" ? { onFatal } : {}),
    });
  } catch (error) {
    throw new CliUsageError(safeErrorMessage(error));
  }
  let bound: { host: string; port: number };
  try {
    bound = await gateway.listen(port, host);
  } catch (error) {
    if (error instanceof Error && /non-loopback bind without client Bearer/.test(error.message)) {
      throw new CliUsageError(error.message);
    }
    if (error instanceof Error && /Gateway state file/.test(error.message)) {
      throw new CliUsageError(error.message);
    }
    throw error;
  }
  installGatewayShutdown(gateway, io);
  writeJson(io.stdout, {
    command: "gateway",
    status: "listening",
    host: bound.host,
    port: bound.port,
    authentication: authToken === undefined ? "none" : "bearer",
    upstreamCredential: apiKey === undefined ? "none" : apiKeyFile === undefined ? `env:${apiKeyEnv}` : "file",
    limits: {
      models: models && models.length > 0 ? models : "any",
      maxRequests: maxRequests ?? "unlimited",
      maxTotalTokens: maxTotalTokens ?? "unlimited",
      ratePerMinute: ratePerMinute ?? "unlimited",
      maxInFlight: maxInFlight ?? 4,
      maxResponseBytes: maxResponseBytes ?? 8_388_608,
      maxAuditBytes: audit === undefined ? "disabled" : maxAuditBytes ?? 67_108_864,
      auditRotate: audit === undefined ? "disabled" : auditRotate ?? "fail-closed",
      budgetWindowMs: budgetWindowMs ?? "disabled",
      maxTokensPerWindow: maxTokensPerWindow ?? "unlimited",
      maxRequestsPerWindow: maxRequestsPerWindow ?? "unlimited",
    },
    audit: audit ?? "disabled",
    stateFile: stateFile ?? "disabled",
    meteringFailureMode,
    // Restored counters, so an operator can see a restart continued a budget.
    counters: { totalTokens: gateway.stats().totalTokens, forwarded: gateway.stats().forwarded },
  });
}

function optionalPositiveInteger(values: ReadonlyMap<string, string>, name: string): number | undefined {
  return parseInteger(values.get(name), name, 1, Number.MAX_SAFE_INTEGER);
}

function installGatewayShutdown(gateway: LlmGateway, io: LabCliIo): void {
  let stopping = false;
  let forceTimer: NodeJS.Timeout | undefined;
  const shutdown = (signal: "SIGINT" | "SIGTERM"): void => {
    if (stopping) return;
    stopping = true;
    writeJson(io.stdout, { command: "gateway", status: "stopping", signal, ...gateway.stats() });
    forceTimer = setTimeout(() => {
      process.exitCode = 1;
      try {
        writeJson(io.stderr, {
          command: "gateway",
          status: "error",
          error: { code: "shutdown_timeout", message: "Gateway shutdown exceeded 10 seconds" },
        });
      } finally {
        // A stuck filesystem or socket must not keep a supposedly stopped
        // gateway alive with its credential and egress route indefinitely.
        process.exit(1);
      }
    }, 10_000);
    forceTimer.unref();
    void gateway.close().then(() => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      if (forceTimer !== undefined) clearTimeout(forceTimer);
      writeJson(io.stdout, { command: "gateway", status: "stopped", signal, ...gateway.stats() });
    }).catch((error: unknown) => {
      process.exitCode = 1;
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      if (forceTimer !== undefined) clearTimeout(forceTimer);
      writeJson(io.stderr, {
        command: "gateway",
        status: "error",
        error: { code: "shutdown_failed", message: safeErrorMessage(error) },
      });
    });
  };
  const onSigint = (): void => shutdown("SIGINT");
  const onSigterm = (): void => shutdown("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
}

function installObserverShutdown(server: Server, io: LabCliIo): void {
  let stopping = false;
  let forceTimer: NodeJS.Timeout | undefined;

  const cleanup = (): void => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    if (forceTimer !== undefined) clearTimeout(forceTimer);
  };
  const shutdown = (signal: "SIGINT" | "SIGTERM"): void => {
    if (stopping) {
      server.closeAllConnections();
      return;
    }
    stopping = true;
    writeJson(io.stdout, { command: "serve", status: "stopping", signal });
    forceTimer = setTimeout(() => {
      process.exitCode = 1;
      writeJson(io.stderr, {
        command: "serve",
        status: "error",
        error: { code: "shutdown_timeout", message: "Observer shutdown exceeded 10 seconds" },
      });
      server.closeAllConnections();
    }, 10_000);
    forceTimer.unref();
    server.close((error?: Error) => {
      cleanup();
      if (error !== undefined) {
        process.exitCode = 1;
        writeJson(io.stderr, {
          command: "serve",
          status: "error",
          error: { code: "shutdown_failed", message: safeErrorMessage(error) },
        });
        return;
      }
      writeJson(io.stdout, { command: "serve", status: "stopped", signal });
    });
  };
  const onSigint = (): void => shutdown("SIGINT");
  const onSigterm = (): void => shutdown("SIGTERM");

  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  server.once("close", cleanup);
}

function usageFailure(io: LabCliIo, command: string, message: string): number {
  writeJson(io.stderr, {
    command,
    status: "error",
    error: { code: "invalid_usage", message },
  });
  return 2;
}

function safeErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message.slice(0, 1_024).replace(/[\u0000-\u001f\u007f]/gu, " ");
  }
  return "Unknown command failure";
}

function writeJson(sink: JsonSink, value: unknown): void {
  sink.write(`${canonicalJson(value)}\n`);
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isDirectExecution()) {
  process.exitCode = await runLabCli(process.argv.slice(2));
}
