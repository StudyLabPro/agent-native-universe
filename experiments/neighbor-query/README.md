# Which neighbor should verify a disputed recognition?

**One measurement helped when a third tick was available. The targeting
rule had no net advantage over choosing a random peer.** Both messaging
arms reached 1,109 correct decisions in time, 114 more than local matching.
The targeted rule fixed one more error and damaged one more correct answer.
Keep the local rule as the baseline and test tighter criteria for querying.

The [protocol](PROTOCOL.md) was committed at `dde3ad4`, the Genesis
implementation at `76e2234`, and the paired panel runner at `4ac1447`.
The [report](report.json) records all 120 runs and 9,600 classifications.
Replaying the event streams and rechecking the observations, round trips
and decisions independently in Python agreed across 122,537 events.

## Fresh libraries 30–49

The reader saw 32 of 128 features. Each neighbor held a disjoint block of 32.
For disputed cues, the targeted rule asked the neighbor whose features
most often distinguished the two leading candidate templates. Each query
and each response cost one credit, one logical compute millisecond and 256
bandwidth units. Both policies queried exactly the same 847 cases.

| Policy | Timely correct / 1,600 | Known correct / 800 | Unknowns falsely accepted / 800 | Repaired | Spoiled | Sends |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Local | 995 | 232 | 37 | 0 | 0 | 0 |
| Targeted | 1,109 | 346 | 37 | 208 | 94 | 1,694 |
| Random | 1,109 | 350 | 41 | 207 | 93 | 1,694 |

Each policy submitted all 1,600 cases within three ticks. A correct
decision identifies a known source or rejects an unknown one. An incorrect
rejection counts as an error. No accepted familiar cue had the wrong label.
The 95% paired bootstrap interval for the mean gain of targeting over
local matching was 4.40 to 7.05 timely decisions per 80-query library.
Against random requests it spanned −1.50 to +1.50. This fails the
prespecified superiority rule. The interval also allows a modest benefit.

Including the same three paid links per library and all task actions, local
matching spent 8,180 credits. Each messaging arm spent 9,874. That is
14.86 additional sends per additional timely correct decision in this panel.
Mean response latency grew from 2.00 to 2.53 ticks. Only 596 correct
decisions in either messaging trace arrived by age two, versus 995 locally.
This describes the recorded traces. An agent aware of a shorter deadline
could choose a different action.

## Transfer check on previously measured libraries 10–29

| Policy | Timely correct / 1,600 | Known correct / 800 | Unknowns falsely accepted / 800 | Repaired | Spoiled | Sends |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Local | 987 | 224 | 37 | 0 | 0 | 0 |
| Targeted | 1,086 | 326 | 40 | 198 | 99 | 1,706 |
| Random | 1,131 | 365 | 34 | 224 | 80 | 1,706 |

All 6,400 legacy records matched the MagicBrain masks, observations, nearest
labels and cosine scores. Targeting lagged random querying by 45 correct
decisions on this separate panel (mean difference −2.25 per library, 95%
interval −3.55 to −0.95). The targeted decision rule compares the two best
stored candidates. The largest error category here is rejection of a known
cue. Evidence that separates two candidates may be poor evidence for deciding
whether either candidate is familiar.

Next, test choosing a block for its ability to change an accept/reject
decision. Compare with matched random requests and a local baseline under
actual two- and three-tick deadlines. Score corrections and new errors
separately. The present results describe synthetic libraries and one logical
network schedule. The model has no real-world transport delays.

## Reproduce

Use Node.js 22 or later, Python 3.12 and NumPy 1.26.4. Set `MAGICBRAIN_REPO`
to a local checkout containing the pinned object from the protocol. The
preparation script reads that commit through Git without altering the
checkout. Run from the ANU repository root.

```sh
set -eu
npm ci --ignore-scripts
npm run check
root=$(mktemp -d)
dir=experiments/neighbor-query
python3 "$dir/prepare.py" "$MAGICBRAIN_REPO" >"$root/panel.json"
node "$dir/panel.mjs" "$root/panel.json" "$root/evidence" run >"$root/rows.json"
node "$dir/panel.mjs" "$root/panel.json" "$root/evidence" verify >"$root/verified.json"
cmp "$root/rows.json" "$root/verified.json"
python3 "$dir/audit.py" "$root/panel.json" "$root/evidence" "$root/verified.json"
node "$dir/analysis.mjs" "$root/verified.json" >"$root/report.json"
cmp "$root/report.json" "$dir/report.json"
```

Each row carries one library and arm in increasing library order. The
80-character labels and predictions strings use 0–7 for known templates,
with a dash for an unknown source or rejection. Choices are 0–2 for the
recipient or a dash for no message. Matching positions across three rows
refer to the same task. These strings support recomputing the comparisons
from the report. Only the original or regenerated journals allow checking
the full evidence chain. Keep incomplete runs for diagnosis and use a new
empty output directory for a fresh trial.
