# When should an agent ask for another measurement?

**With a budget of 32 sends per 80 tasks, asking only when three ticks
were available gave 2,049 correct decisions in time out of 3,200.**
Silence gave 1,955 and the previous rule gave 1,854. Deadline-aware
agents spent 1,272 messages across 40 libraries and missed no deadlines.
All 321 missed deadlines under the previous rule came from asking for a
measurement when only two ticks were available.

This is an ANU simulation of agents acting on synthetic recognition cues.
Ticks order events in Genesis. Their duration in a physical network is
unknown. The conclusion assumes a known deadline and fixed service times.

## What changed?

The [stage 11 study](../message-budget/README.md) used a common deadline
for a whole stream. Here, each of 40 new libraries supplied 80 tasks with
40 short deadlines and 40 long ones, shuffled independently of the cues.
The [protocol](PROTOCOL.md) was fixed in `57f6411` before generating any
inputs. The engine and sampling changes are in `4c1698f`, the input digest
and panel runner in `04e0147`, and the scoring in `c2ec5f3`.

All three policies used identical observations and paid for three links.
A request and a reply cost two sends. The previous policy spent them on
disputed cues in arrival order. Deadline gating served only disputed cues
with three ticks available. Short cues received local decisions immediately
on the original local schedule. Neither policy could spend more than 32
sends in a library. The silent policy left the allowance untouched.

## Why did accuracy improve?

Each row covers the same 3,200 admitted tasks. A correct decision includes
a correct rejection of an unknown. Rejections overlap the correct and
incorrect counts. Timeouts count as failed decisions and are separate
from incorrect submissions. False accepts are counted on 1,600 unknowns.

| Policy | Correct | Incorrect | Late | All rejections | Known rejected | False accepts | Sends | Credits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Silence | 1,955 | 1,245 | 0 | 2,655 | 1,150 | 95 | 0 | 16,360 |
| Previous | 1,854 | 1,025 | 321 | 2,400 | 958 | 67 | 1,280 | 17,319 |
| Deadline gate | 2,049 | 1,151 | 0 | 2,573 | 1,062 | 89 | 1,272 | 17,632 |

Each cell below counts timely correct responses out of 1,600 tasks in that
deadline stratum. The two-tick stratum includes 799 unfamiliar cues and
the three-tick stratum 801.

| Policy | Two ticks | Three ticks | Short sends | Long sends |
| --- | ---: | ---: | ---: | ---: |
| Silence | 982 | 973 | 0 | 0 |
| Previous | 840 | 1,014 | 642 | 638 |
| Deadline gate | 982 | 1,067 | 0 | 1,272 |

Deadline gating recovered 142 correct local decisions lost to timeouts
and added 53 correct decisions on the longer tasks relative to the old
rule. Compared with silence it repaired 143 mistakes and spoiled 49 good
decisions, a net gain of 94 (2.94 percentage points). This gain cost 1,272
additional credits. The previous rule spent more messages but fewer credits
than deadline gating because expired tasks never paid for a submission.

## How stable is the gain?

The sampling unit is a library. For 100,000 paired bootstrap resamples of
40 libraries, the mean gain per 80 tasks and two-sided 97.5% percentile
interval were +2.35 [1.55, 3.10] relative to silence and +4.875 [3.975,
5.80] relative to the previous rule. The intervals account for the two
prespecified contrasts. Compared with silence, 33 libraries improved,
five tied and two worsened. Compared with the previous rule, 39 improved
and one worsened.

The gate met all prespecified criteria for further validation. The false
accept count fell by six versus silence, but it rose in eight libraries.
The older policy had only 67 false accepts while allowing 91 unfamiliar
cues to expire. The smaller count alone does not establish safer recognition.
A new experiment should vary the share of urgent tasks and delay delivery
unpredictably before extending the rule beyond this simulator.

## Verification and reproduction

The [report](report.json) records every paired prediction and run identity.
A second pass through Genesis verified event replay and final attestations.
An independent Python check reconstructed the requests, replies, outcomes,
timeouts and costs from 104,344 events across 120 runs. The 9,600 task
opportunities reuse the same 3,200 cues across policies. All 340 stage 11
runs also passed replay and reproduced the earlier report byte for byte.

Use Node.js 22 or later, Python 3.12, NumPy 1.26.4, and a MagicBrain checkout
containing the [pinned code and calibration](../neighbor-query/PROTOCOL.md).
Set `MAGICBRAIN_REPO` to that checkout. Run from the repository root.

```sh
set -eu
npm ci --ignore-scripts
npm run check
root=$(mktemp -d)
dir=experiments/mixed-deadlines
python3 experiments/neighbor-query/prepare.py --mixed "$MAGICBRAIN_REPO" >"$root/panel.json"
node "$dir/panel.mjs" "$root/panel.json" "$root/evidence" run >"$root/rows.json"
node "$dir/panel.mjs" "$root/panel.json" "$root/evidence" verify >"$root/verified.json"
cmp "$root/rows.json" "$root/verified.json"
python3 "$dir/audit.py" "$root/panel.json" "$root/evidence" "$root/verified.json"
node "$dir/analysis.mjs" "$root/verified.json" >"$root/report.json"
cmp "$root/report.json" "$dir/report.json"
```
