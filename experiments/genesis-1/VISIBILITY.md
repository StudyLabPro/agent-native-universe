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
