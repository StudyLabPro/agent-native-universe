# When should an agent spend a message on a second measurement?

ANU stage 12. Freeze this prospective test before generating the panel.
The starting point is the [stage 11 study](../message-budget/README.md)
at `c0b2450a53e42bb2084c4d8d1f88325b22354401`. Keep the paired-v2
Genesis engine, four agents, three paid links, task rates, masked
observations, score cutoffs, dispute window, peer selection and all costs
from that study. Change only the inputs, schedules and one policy.

## Held-out data

Generate 40 new libraries numbered 50 through 89 with Python 3.12 and
NumPy 1.26.4 using the pinned MagicBrain generator and calibration from
[stage 2](../neighbor-query/PROTOCOL.md). Retain all 80 cues in each library.
Seed the PCG64 generator for sources, corruptions and masks with
`[20261227, 12, library]`. Apply an independent default_rng shuffle to
the cues using `[20261227, 13, library]`. Shuffle 40 twos followed by
40 threes separately with `[20261227, 14, library]`. Assign these deadlines
as ticks after creation, in arrival order. Use the same 3,200 cues and
deadlines in all three policies. Never reclassify an expired task as
an abstention. Stop if inputs or evidence checks fail.

## Policies and paired controls

Each library has a fresh allowance of 32 sends for 80 decisions. A request
and its reply consume two sends. No borrowing or reprioritisation. At most
one new task per tick, first created at tick 2, final tick 85.

- Silence uses the existing zero-send rule and leaves the allowance unused.
- The stage 11 rule asks on the first 16 disputed cues, regardless of deadline.
- The new rule asks on the first 16 disputed cues with three ticks available.
  A two-tick cue falls back immediately to local matching and spends nothing.

Use real task expirations in Genesis for the old rule. Verify complete event
replay and attestation for all 120 runs, identical configuration and task
hashes within each library, zero violations, three links and four surviving
agents. Independently recompute observations, actions, costs, deadlines,
predictions and expiration events from the journals in Python. Require
exact agreement. Check legacy replay against stage 11 as a separate control.

## Scoring and decision

Report all libraries and the two deadline strata. Count correct decisions
(including correct rejection of unknowns), incorrect submissions, expired
tasks, rejections, false accepts on unknowns, messages, credits, bandwidth,
and repairs and losses versus silence. Report the denominator of each
stratum. A timeout is a failed decision. Correct plus incorrect plus
expired must equal the number of admitted tasks.

The primary outcome is correct decisions in time. Compare the new policy
against both controls by paired difference per library. Use 100,000
bootstrap resamples of 40 whole libraries with replacement, stream
`mixed-deadlines-v1-bootstrap`, identical draws for both contrasts.
Report two-sided 97.5% percentile intervals, nearest ranks 1,250 and
98,750, for Bonferroni coverage across the two primary contrasts.
Strata are descriptive. Retain the rule for further validation only if
both lower bounds are positive, there are no timeouts, and total false
accepts do not exceed silence. This is an observed safety check, not
a noninferiority test. Keep the limits and thresholds fixed regardless
of outcome. A tick is logical time and the inputs are synthetic.
