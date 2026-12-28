# When is a second observation worth two messages?

At a three-tick deadline, a cap of 32 sends per 80 tasks gave **1,029
correct decisions in time instead of 995** without messaging. At a
two-tick deadline the same rule gave **841**. Waiting for either the
measurement or the time limit cost more correct decisions than any
query could recover on the short schedule.

This is a sensitivity test on the [stage 2 sample](../neighbor-query/README.md).
The [protocol](PROTOCOL.md) was frozen in `d0ebf86`, the Genesis policies
in `ddaef12` and the panel runner in `e949fd4`. We repeated the same 1,600
synthetic recognition cues from 20 libraries, with the same four agents,
three paid links and decision thresholds. Unknown sources account for 800
cues. Correctly rejecting an unknown counts as correct. Every request
and reply consumes two sends in total. Each library has its own budget.
The first disputed cues consume the budget in arrival order.

## What changes as the budget falls?

The denominator for each decision column is 1,600. Every task got a
submission in time at the three-tick deadline. For the shorter deadline
the final column counts all on-time submissions, including mistakes.

| Send limit per library | Sends used across 20 libraries | Correct at 3 ticks | False accepts at 3 ticks / 800 | Correct at 2 ticks | Submitted at 2 ticks |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 160 | 1,694 | 1,109 | 37 | 596 | 753 |
| 64 | 1,280 | 1,078 | 36 | 692 | 960 |
| 32 | 640 | 1,029 | 41 | 841 | 1,280 |
| 16 | 320 | 1,009 | 36 | 914 | 1,440 |
| 8 | 160 | 1,001 | 34 | 958 | 1,520 |
| 0 | 0 | 995 | 37 | 995 | 1,600 |

**The prespecified 32-send policy failed the false acceptance criterion.**
At three ticks it corrected 73 local mistakes and spoiled 39 correct local
decisions. That is a net gain of 34, or 2.125 percentage points over
62.1875% locally. The mean improvement per 80-task library was 1.70
correct decisions (paired 95% bootstrap interval 0.70–2.65). However,
false accepts increased from 37 to 41. Cost per admitted task rose from
5.1125 to 5.5125 Genesis credits. The other limits are descriptive.
Choosing 64 retrospectively would require a fresh validation panel.

**At two ticks all 320 funded queries expired.** The reader has to
receive the peer response, evaluate it and then submit on the following
tick. At this limit there were 1,280 timely submissions including 439
wrong answers, and 154 of the 320 expirations displaced correct local
decisions. Average cost was 5.3125 credits because an expired task
incurred no submit charge. A separate policy checked the deadline before
asking. It restored all 1,600 timely submissions and 995 correct
decisions with zero sends at two ticks. At three ticks it matched the
160-send arm.

## What the replay establishes

All three original controls matched their per-task records and evidence
commitments. Targeted and random requests both scored 1,109 at age
three and 596 by age two in the original traces. The new targeted arm
with a 160-send cap reproduced 596 under an actual two-tick deadline
and recorded 847 expiration events. This comparison is specific to
the logical schedule. It cannot predict physical transport delays or
the value of querying on a different stream.

The [report](report.json) includes the paired scores, pointwise intervals
and 340 run records. An independent Python audit checked 317,460 events
and 27,200 task opportunities. The latter count includes repeated
presentations of the same 1,600 cues. The score strings use `x` for
expiry and `-` for rejection. Next, compare a deadline-aware rule with
local matching on unseen libraries with mixed deadlines. Require more
timely correct decisions without raising false accepts or missing deadlines.

## Reproduction

Use Node.js 22 or later, Python 3.12 and NumPy 1.26.4. Set
`MAGICBRAIN_REPO` to a checkout containing the Git object pinned in
the original [sampling protocol](../neighbor-query/PROTOCOL.md).
The input hash is checked before the new panel runs.

```sh
set -eu
npm ci --ignore-scripts
npm run check
root=$(mktemp -d)
dir=experiments/message-budget
python3 experiments/neighbor-query/prepare.py "$MAGICBRAIN_REPO" >"$root/panel.json"
node "$dir/panel.mjs" "$root/panel.json" "$root/evidence" run >"$root/rows.json"
node "$dir/panel.mjs" "$root/panel.json" "$root/evidence" verify >"$root/verified.json"
cmp "$root/rows.json" "$root/verified.json"
python3 "$dir/audit.py" "$root/panel.json" "$root/evidence" "$root/verified.json"
node "$dir/analysis.mjs" "$root/verified.json" >"$root/report.json"
cmp "$root/report.json" "$dir/report.json"
```
