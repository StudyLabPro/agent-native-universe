# Genesis-1 · Is a referral worth its cost?

## Protocol frozen before the panel

Use 30 new seeds, `visibility-v1-01` through `visibility-v1-30`. Run every
seed under each combination of three policies and two visibility modes.
The primary contrast is peer forwarding minus independent claiming in
partial visibility. Full visibility and central dispatch are controls.
Run all 180 cells before reporting the decision.

Use the Genesis paired-v2 engine and default configuration with 16 agents,
600 ticks and the same seed for the task generator and the world. Keep the
price, bandwidth, retirement and load pressures at ticks 100, 200, 300 and
400. Give **every** agent 10,000 initial credits in **every** cell to cover
the concentration of sends at the dispatcher. Keep the other resource
budgets and action prices. Save the final checkpoint at tick 600.
Require the same 1,203 actual arrivals, deadlines, inputs, slot priorities
and three retirements in all six arms of each seed. Require full protocol
replay. Do not replace a failed seed with a new draw.

All policies use the same paid mesh of peer links, established at tick 1.
Each worker can claim one task, compute its solution on the next tick,
then submit it one tick later. Continue claimed work before new claims.
Prefer the oldest live tasks with a worker-specific rotation among ties.
Do not show other agents' submissions. At creation, draw a permutation of
active workers from the world seed and task ID. Initially only the first
four see the task under partial visibility. In the control, all do.
Retirement never expands an existing task's initial audience.

- **Independent** workers claim only what they observe directly.
- **Peer** workers use the same rule but also accept referrals. If a task
  is still unclaimed at ages 3, 6, 9 or 12 ticks, its first surviving
  witness forwards it to the next outside worker in the original draw.
  Each opportunity costs one message even when the task is claimed during
  that tick. In full visibility no outside worker exists.
- **Central** workers can claim only assigned tasks. The first surviving
  witness other than the dispatcher reports each arrival once, starting
  at tick 2. The first active worker by ID dispatches only received reports,
  assigning in round-robin order over active workers. It may take a turn
  itself, in which case no return message is needed. Reports and
  assignments are available on the next tick. There is no retry if an
  agent retires with work in flight.

Each report, assignment or referral is a paid Genesis send to a single
recipient. Count all delivered messages, including redundant referrals.
No policy may use more than four sends per task. Count communications
separately from the common cost of establishing links.

Score evaluator-accepted tasks completed by their deadline and by tick
600 divided by all admitted tasks, including unfinished tasks. Also give
a descriptive slice of tasks born in ticks 401–575, whose deadlines fit.
Resample 30 whole seed pairs with replacement 100,000 times with the
deterministic stream `visibility-v1-bootstrap`. Use nearest-rank 2.5% and
97.5% percentiles of the mean difference in percentage points. Require
all of the following under partial visibility.

1. Peer wins strictly in at least 20 of 30 pairs.
2. The lower 95% endpoint is positive.
3. Across all seeds, extra completions are positive and extra messages
   divided by extra completions are at most ten.
4. Central dispatch does not match or exceed peer completions with fewer
   messages in aggregate.

Otherwise do not recommend adding peer forwarding. Costs are conditional
on this arrival process and referral schedule. These simulations cannot
establish a benefit on a deployed network.

## Results

**Do not add this referral policy.** With four original witnesses it lost
all 30 matched comparisons. It sent 57,014 messages and finished 4,367
fewer tasks on time than independent claiming. The mean difference was
−12.10 percentage points. The 95% paired bootstrap interval ran from
−13.79 to −10.42 points. There was no extra completion to price. Both
the stability and cost requirements failed.

[All 180 run records and the decision](visibility-report.json) come from
3,230,431 replayed events on Node.js 26.14.0. Each row below covers 30
worlds with 36,090 tasks, including 21,000 born in ticks 401–575.

| Visibility | Policy | On time | Rate | Messages | On time in load cohort |
| --- | --- | ---: | ---: | ---: | ---: |
| Four workers | Independent | 34,688 | 96.12% | 0 | 21,000 |
| Four workers | Peer | 30,321 | 84.01% | 57,014 | 18,230 |
| Four workers | Central | 35,586 | 98.60% | 69,385 | 21,000 |
| All workers | Independent | 35,839 | 99.30% | 0 | 21,000 |
| All workers | Peer | 35,839 | 99.30% | 0 | 21,000 |
| All workers | Central | 35,586 | 98.60% | 69,385 | 21,000 |

The partial peer and independent arms both reached 11,930 completions by
tick 400. The difference emerged after the load increase. Even restricting
the comparison to the load cohort with complete deadline windows leaves
a deficit of 2,770 tasks. The cutoff alone cannot explain the loss.
With full visibility the two arms tied in each world, as required.

Central dispatch gained 898 completions over independent claiming under
partial visibility at 77.27 messages per additional completion. It sent
more messages than peer forwarding, so the dispatch veto did not apply.
These observations leave open whether repeated claims on the same tasks
or resource contention caused the peer loss. Distinguishing them would
require a separate experiment.

![Mean cumulative extra messages and completions relative to independent claiming](visibility-cost.svg)

## Interpretation and limits

The protocol was frozen at `26f3bfe` and the simulation implementation at
`88d6630`. These cells have different policy IDs from the five-world pilot.
Their rates should only be compared **within this panel**.

The independent control uses the same paid mesh as the other cells and
does not send. This makes the primary difference about referrals at a
fixed topology. The partial and full worlds use a common random permutation
for each task. In the full condition the peer policy has no outside
recipient, so it must match independent claiming exactly. The dispatcher
can act on its own allocation immediately after processing a report. Every
other recipient observes a new assignment no earlier than the next tick.
Observation uses the standard 64-message inbox. The reporting rule and
four arrivals per tick keep new reports well inside this window.

The denominator trades off timeliness against the simulation cutoff.
It penalizes messages that add latency near tick 600. The load-window
counts avoid that right-edge effect. Both the message ratio and the
ten-message ceiling refer to additional successful tasks, never to all
tasks. A zero or negative gain has no such ratio and is stored as `null`.

## Reproduction

On Linux with Node.js 22 or later, start from a clean checkout of the
revision containing the readout. Use an empty writable directory for
the evidence. The second argument sets the number of concurrent isolated
cells, from 1 to 12. It never changes row order or seed selection.

```sh
set -e
npm ci --ignore-scripts
npm run build
root=$(mktemp -d)
node experiments/genesis-1/visibility-panel.mjs "$root" 2 run > "$root/rows.json"
node experiments/genesis-1/visibility-analysis.mjs "$root/rows.json" > "$root/report.json"
cmp "$root/report.json" experiments/genesis-1/visibility-report.json
node experiments/genesis-1/visibility-chart.mjs > "$root/cost.svg"
cmp "$root/cost.svg" experiments/genesis-1/visibility-cost.svg
```

To audit an existing run root, replace `run` with `verify` and use a
fresh output file. Every cell must pass protocol replay, summary and
metrics verification and a local attestation check. A fresh simulation
also checks the live state against replay before writing the summary.
The verified per-cell rows are an intermediate product. A JSON file by
itself cannot establish event provenance. The analysis requires all 180
expected identities and verifies that arrival fingerprints and actual
retirements agree within each seed.

A cell timeout or nonzero exit invalidates the panel. Keep the run root
for inspection. A fully attested cell is replayed on restart. An interrupted
policy run has no resumable checkpoint. Preserve it and rerun the panel in
a new empty directory.

The report includes individual counts, task and event digests, local
commitments and cumulative cost curves sampled every 25 ticks.
`accepted` means a task accepted by the evaluator within both its deadline
and the run. `messages` counts all sends, disaggregated in `counts`.
`pending` counts tasks unresolved at cutoff, including tasks whose
deadlines extend past tick 600. The confidence interval describes seed
variation within this fixed Genesis workload. A commitment binds the
local evidence without certifying an independent replication.
