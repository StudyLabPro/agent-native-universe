# Paired Genesis-1 protocol v2

The logical `baselines` command defaults to `--design paired-v2`. Ordinary
logical runs and historical configurations without `randomization` retain
their original engine. To reproduce the historical comparisons use
`--design legacy-v1`. The paired engine has a distinct manifest identity,
`genesis-paired-v2.0.0`. It does not accept cognitive agents.

## What is held constant

* `taskStream.realizationSeed` selects tasks and oracles, the withdrawal
  lottery, and the priority of every (tick, agent, local action index) slot.
  The task generator is unchanged. Pressure and priority draws have separate
  domains. If one agent abstains, the other slots keep their relative order.
* `seed`, universe ID and policy ID select an arm's private decision stream.
  The CLI uses the same seed string for the world unless the config supplies
  an explicit realization. A second policy replicate can vary `seed` while
  holding the realization fixed. Different replicates of one world are not
  independent worlds.
* Run IDs still bind the complete configuration, engine, universe and policy.
  Event replay recomputes the observed withdrawals and the digest of actual
  task IDs, creation ticks, deadlines, families and inputs. A saturated queue
  can admit different work under different policies. The command refuses
  a paired comparison if these exposures differ, retaining the run evidence.
  The local final attestation binds this check through the summary hash.
  It provides no independent timestamp or external endorsement.

## Fixed comparison

Use the five historical seeds, 16 agents and 600 ticks. The unit of
analysis is one seed. Report A minus D as the exploratory contrast for link
adaptation. Use all created tasks in the denominator, counting unfinished
work as unsuccessful. Also report success for tasks born at ticks 401–575
inclusive, so the full 25-tick deadline lies inside the run. Report raw
counts, per-seed paired differences in percentage points and tail latency.
Do not infer equivalence from five seeds, or treat tasks sharing a world as
independent. This pilot studies scheduling under pressure. It does not test
a shared-object transaction protocol, hardware network quality or cognition.

```sh
npm ci --ignore-scripts
npm run build
for seed in default s02 s03 s04 s05
do
  node dist/lab/runner.js baselines --data-dir ./runs --ticks 600 \
    --arms A,C,D,E,F --design paired-v2 --seed "genesis-1-$seed"
done
```

## Independent calculation

```sh
node experiments/genesis-1/paired-analysis.mjs ./runs > paired-report.json
```

Require exit status zero before consuming a report. The analyser selects
all 25 manifests from the protocol constants. Each run is replayed from
its event log, with final state, metrics, summary and local attestation
checked before aggregation. It refuses a different workload or unmatched
world. It does not trust labels in an exported comparison file.

The denominator for success is 1203 admitted tasks per world. The load
window contains 700 tasks. Percentages use counts before any rounding.
The exploratory interval enumerates all 3125 ordered bootstrap samples
of five paired seeds, with nearest-rank 2.5% and 97.5% endpoints. These
endpoints can be unstable with five worlds. The two-sided sign test
conditions on non-ties, assuming independent fair signs under its null.
Even five wins give p = 0.0625. The window analysis is descriptive.

## Bounded execution and recovery

The one-command pilot runs the same frozen manifests in isolated processes.
It uses one cell per worker and a 900-second execution limit for each
simulation and its verification together. Each successful cell immediately
undergoes a full replay. The report is written only after all 25 checks.
Progress and diagnostics use standard error. Use Linux, Node 22 or later
and the build steps above.

```sh
node experiments/genesis-1/paired-pilot.mjs ./runs > report.json &&
  cmp report.json experiments/genesis-1/paired-report.json
```

If a worker times out or exits, inspect its seed, arm, run ID and logs.
Preserve the entire stopped evidence root. With the same code, dependency
lock and inputs, choose a separate fresh directory and a read-only original.

```sh
node experiments/genesis-1/paired-pilot.mjs ./new-runs ./runs > recovered.json &&
  cmp recovered.json experiments/genesis-1/paired-report.json
```

The second invocation fully replays completed original cells in place.
It regenerates unfinished cells from genesis in the fresh directory and
requires every earlier event byte to match the new prefix. Both roots are
then needed to reproduce the report. Neither stale writer leases nor
incomplete logs are deleted. A missing source manifest, conflicting
attestation, ambiguous duplicate completion or mismatched prefix requires
inspection. Do not pool runs made with different engine revisions.

## Observed pilot

The [machine-readable report](paired-report.json) was calculated from the
engine at `29c012af004d59f267dba86a4894e597d0ceaf05` on Node 22.23.2.
All 25 event streams were replayed and the final local attestations
recomputed, covering 296,554 events. Each world matched its five task digests
and withdrawal lists. Across five worlds each arm faced 6,015 tasks, of
which 3,500 belonged to the fixed load window. The table reports accepted
tasks, with p95 given as the range of per-world values in logical ticks.

| Arm | Accepted | Success | Load window | Expired | Pending | p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A adaptive links | 5830 | 96.924% | 3432 | 69 | 116 | 9–13 |
| C free actions | 5858 | 97.390% | 3459 | 42 | 115 | 10–13 |
| D links suppressed | 5829 | 96.908% | 3431 | 71 | 115 | 10–14 |
| E central dispatch | 5870 | 97.589% | 3500 | 0 | 145 | 14 |
| F frozen roles | 4928 | 81.929% | 2846 | 649 | 438 | 24–25 |

A minus D accepted counts were +4, +4, +25, −6 and −26. The mean
difference was +0.0166 percentage points. The exploratory paired bootstrap
interval was [−1.164, +1.214] percentage points and the two-sided sign
test returned p = 1. Arm D wraps the same neutral policy, but its policy
stream differs by arm. Assignment controls the world, not every policy
draw. The pilot does not establish a benefit or equivalence. E completed
every task in the load window with a higher p95 than A on all five seeds.

One earlier worker stopped during tick 496 in arm C of the default world.
The cause was not recoverable from the surviving data. No stale lease was
removed. The fresh run matched all 4,652,185 bytes of the interrupted
8,241-event prefix. The remaining 21 completed runs were reused only after
checking the implementation, manifests and inputs. Four runs were executed
in a separate evidence root and the full panel was replayed there.
