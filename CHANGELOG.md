# Changelog

All notable changes to Agent Native Universe are documented here. The project
follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Flight decisions

- Added [three-branch comparisons](experiments/flight-fork/README.md)
  with real Genesis deadlines. A matched local control reproduced all
  preferred options for fewer credits than either distributed strategy.
- Protocol replay now verifies stored branch evidence against the original
  decision, including the actor, memory key and complete stored value.

### Neighbor measurements

- [Mixed deadlines](experiments/mixed-deadlines/README.md) now keep
  per-cue deadlines in the recognition manifest. A 32-send policy that
  skips urgent queries gained 94 correct decisions over silence in
  3,200 new trials. The earlier fixed-deadline reports still replay.

- [Send caps and deadlines](experiments/message-budget/README.md) now
  reproduce both the original three-tick recognition panel and measured
  two-tick expirations. Restricting messages increased timely accuracy
  under the shorter deadline and reduced it under the longer deadline.

- Added [paired queries for masked recognition](experiments/neighbor-query/README.md).
  Both messaging policies improved timely decisions at three ticks. Selecting
  peers by template disagreement failed to beat random querying on fresh data.

### Genesis-1 scheduling

- Added [six matched queue conditions](experiments/genesis-1/VISIBILITY.md)
  with per-agent visibility, charged referrals, report-based dispatch and
  a reproducible seed-paired comparison.
- New queue runs hold one pinned event log descriptor across the simulation
  and check its identity before replay. Historical policies retain their
  original observation and recording paths.

### Versioned local evidence

- Added [`exchangeEvidence`](docs/EVIDENCE_EXCHANGE.md) for source-specific
  corrections, withdrawals, explicit conflicts and UTF-8 delta accounting.
  The `exchangeObservations` API remains unchanged.
- An optional `stopAfter` observer can end the exchange at any completed
  round or before the first transfer.
- Restricted `peer` in boundary and protocol review callbacks to `PeerView`.
  Consumers that used the full peer snapshot must explicitly share the
  required data on the link.

### Genesis-1 paired controls

- Baselines now share world randomness across arms with independent policy
  streams and an explicit legacy reproduction mode.
- Added a bounded pilot runner, replay-verified paired analysis and the
  [five-world experimental readout](experiments/genesis-1/PAIRED.md).
  The comparison found no measurable advantage for adaptive links.
- PR validation also covers pull requests into the laboratory branch.

### Local observation exchange

- Added optional membership tracking and local representative selection to
  `exchangeObservations`. Index sets travel over the existing links. Calls
  without tracking keep the original return shape and message counts.

### Controlled LLM egress

- Added a dependency-free OpenAI-compatible gateway and `anu lab gateway` CLI
  command. The gateway holds the provider credential, exposes only bounded
  non-streaming chat completions, requires strong client authentication for
  non-loopback binds, enforces model/request/rate/concurrency limits, validates
  usage fail-closed, and writes a bounded metadata-only audit trail.
- Added an opt-in Compose cognitive topology: the universe worker has only an
  internal route to the gateway, while the gateway alone joins the egress
  network and receives the file-mounted provider secret. The worker reads a
  separate file-mounted gateway token.
- Gateway identity hashes the configured upstream and is read before the
  cognitive manifest is created, preventing two upstream URLs behind the same
  gateway hostname from silently sharing evidence identity.
- Documented the metering boundary explicitly: the local accounted-token value
  is a post-response stop threshold, while the hard financial cap belongs to
  the provider-scoped key/account.

### Universe Lab

- Genesis runs can now put a model in the loop: cognition cohorts record every
  answer as replay input (`cognition.recorded`), fall back to the neutral
  policy on provider failure, and take a separate engine identity
  (`genesis-cognitive-v1.1.0`) so cognitive evidence can never be mistaken for
  seed-reproducible evidence. The manifest binds the consulted model through
  `cognitionId` — model, endpoint host and consultation budget are hashed into
  the runId, so rerunning a cohort against a different model can never recover
  another model's completed evidence.
- Added the experiment plan's §33 control arms (`baselines` command): central
  dispatch, fixed roles, no link adaptation, free physics — each a
  manifest-bound deterministic policy producing evidence of the same grade as
  the treatment. The comparison pins one task realization for every arm via
  `taskStream.realizationSeed`; without the field the task stream stays bound
  to the run identity, byte-for-byte as before.
- Population comparison is now multi-objective (Pareto dominance, NSGA-II
  style ranks and crowding in integer ppm) instead of a single score. A flat
  objective axis no longer grants arbitrary boundary points infinite crowding.
- Recorded the first two §33 readouts in `experiments/genesis-1/BASELINES.md`,
  including the 600-tick crisis run in which the fixed-roles arm collapses
  under a ×4 load spike while every other arm absorbs it.

### Metered cognition

- A reservation can now be enforced as a real spending ceiling through
  `CognitiveBillingPolicy.overrunPolicy: "reject"`. The provider is still paid
  for work it genuinely performed, but only up to the reservation, and the
  breach is raised as `CognitiveOverrunError` carrying the unbilled remainder.
  The previous behaviour — drawing the difference from the agent's balance —
  remains the default under `"topUp"`.
- Overruns are reported in `ThoughtResult.overruns` even when they are absorbed,
  so an exceeded bound can no longer pass unobserved.
- A thought that fails *after* the provider has answered now settles the
  delivered usage instead of refunding it, and declares any part it could not
  bill. A thought that never reached the provider is still refunded in full.
  Previously both cases were refunded, letting the ledger record zero for tokens
  that had really been consumed.
- Added `experiments/mws-kimi`, a live falsification harness that established
  the above against a reasoning model on MWS Cloud, where the provider ignores
  the requested `max_tokens` entirely.

### Toolchain

- Adopted the stable native TypeScript 7 compiler after the complete Node.js 22
  runtime and production-container checks passed.
- Updated the official checkout and Node setup actions to v7.
- Kept Node.js 22 as the verified minimum and added a complete runtime lane on
  the Node.js 24 Active LTS line.
- Constrained `@types/node` major updates to the declared minimum-runtime
  boundary; future major type upgrades must move the runtime, image, and CI
  contracts together.

## [1.0.0] - 2026-08-19

The first stable release establishes ANU as an executable agent-native runtime
and a reproducible laboratory for studying emergent organization.

### Runtime

- Stable NanoAgent, LinkProtocol, living-graph, distributed, autonomous, and
  laboratory package entrypoints.
- Authenticated and encrypted multi-machine discovery, relationship negotiation,
  synchronization, network BFT, and deterministic view change.
- Durable double-entry resource economy with reservations, atomic settlement,
  recovery, and metered provider-neutral LLM cognition.
- Continuous reversible NanoAgent-to-MetaAgent organization.

### Universe Lab

- Role-neutral Genesis-1 world with finite resource physics, hidden-oracle
  evaluation, deterministic pressures, capability creation, messaging, and
  externally measured specialization.
- Canonical hash-chained JSONL evidence, strict semantic replay, immutable run
  identities, deterministic final attestations, and independently verifiable
  commitments.
- Durable tick-boundary checkpoint/resume and process-isolated population
  workers with deterministic scheduling-independent results.
- Bounded, descriptor-anchored evidence I/O that rejects traversal, symlink
  replacement, oversized artifacts, mutation during verification, and ambiguous
  run identities.

### Observer

- Production-grade, dependency-free read-only UI served by the Observer itself.
- Accessible run catalogue, outcome metrics, metric history, structural signals,
  attestation status, and redacted event-window inspection.
- In-memory Bearer-token session for the opt-in edge; no browser persistence of
  the application token.
- New bounded GET /api/runs/:runId/metrics endpoint and machine-readable
  service contract at GET /api.
- Strict CSP and cross-origin, framing, referrer, permissions, MIME, and cache
  response policies.

### Operations

- Hardened multi-stage Node.js 22 Docker image and fail-closed Compose roles for
  internal observation, authenticated edge observation, and one-shot runners.
- Stable CI and tag-driven release workflow; obsolete self-modifying upgrade
  workflows removed.
- Versioned hardened Universe Lab image published to GitHub Container Registry.
- GitHub Release archives include a CycloneDX SBOM and SHA-256 checksums.
- Release, security, contribution, deployment, capacity, and Observer contracts
  documented.

### Known boundary

One 64-agent × 10,000-tick reference universe completed with full semantic
replay and attestation. The complete 32-universe population remains an explicit
capacity target, not a v1.0.0 throughput guarantee. Scientific correctness,
recovery, evidence integrity, and process isolation are covered; the measured
single-universe envelope is in docs/LAB_CAPACITY.md.

[Unreleased]: https://github.com/StudyLabPro/agent-native-universe/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/StudyLabPro/agent-native-universe/releases/tag/v1.0.0
