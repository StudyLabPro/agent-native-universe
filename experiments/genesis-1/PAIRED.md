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
