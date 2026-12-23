# What does a message buy under a deadline?

ANU stage 11. Freeze this protocol before running the budget experiment.
The starting code is `aa93e81`. The [stage 2 protocol](../neighbor-query/PROTOCOL.md)
defines the task stream, 32-bit observations, three peers, disputed score
window, targeted choice, decision cutoffs and fixed world costs. Retain all
of them. Reuse the **same** 20 primary libraries (30–49) and the same order
of 80 cues per library, 800 known and 800 unknown across the panel. The
full 40-library input SHA-256 is
`8c3f06b6e0c389835875325308bdfaaae31afae46b67d02e69678b7a07281d83`.
This measures sensitivity on the original sample. It is not a fresh test.

## Fixed comparisons

1. Rerun and replay the original independent, targeted and random arms at
   three ticks. Require the original evidence commitments and individual
   choices, including the 995 local and 1,109 targeted and random correct
   decisions. Recount those correct by age two (995, 596 and 596).
2. Run the targeted rule with hard caps of 160, 64, 32, 16, 8 and 0 sends
   **per library**. Reserve two sends per round trip in arrival order.
   Each disputed task gets at most one measurement. When the cap runs out,
   immediately follow the local decision schedule. No borrowing across
   libraries. Zero is local-only with the same three paid connections.
   160 can cover every task. Do not change targets, thresholds or task order
   to improve the results. Repeat with actual deadlines of three and two
   ticks after creation. A queued answer that missed the deadline must
   expire in Genesis and is never a rejection of an unknown cue.
3. As a timing control run the 160-send policy with an explicit veto on
   requests when the known deadline is shorter than three ticks. Run this
   control at both deadlines. Expect local-only decisions at two ticks
   and unconstrained targeted decisions at three.

The 17 runs per library total 340 runs and 27,200 task opportunities.
Keep all libraries and report any validation failure. Require the complete
event replay, final attestation, zero violations, no retired agents,
same task hashes within each deadline, and identical observations and
labels across deadlines. Check requests, replies, costs, timestamps,
decisions and actual expiration events independently against the journals
using Python and the frozen panel. Each capped trajectory must equal
its designated local or full-budget decision for every task. Check nested
request sets and compare the measured two-tick endpoints to the previous
age-two counts.

## Outcomes

Use 1,600 admitted tasks as denominator for every arm. Report correct
and total submissions on time separately, late tasks, incorrect
submissions, false acceptance of unknowns, corrected and spoiled local
decisions, sends and total Genesis credits. Use `x` for expiration and
`-` for rejection in the score strings.

The primary contrast is the 32-send targeted cap against local at three
ticks. It permits at most one query per five tasks on average. Compute
pointwise 95% percentile intervals for the mean paired difference in
correct decisions per library by resampling the **20 whole libraries**
with replacement 100,000 times (nearest ranks, deterministic Genesis
stream `message-budget-v1-bootstrap`). Other caps and the timing check
are descriptive. Recommend this cap for a new trial only if the lower
bound exceeds zero, false accepts do not exceed the local count, and
no deadlines are missed. Do not pick a post-hoc winning cap. A separate
test on other libraries and schedules would be needed for generalisation.
