# Which flight options reach the reader in time?

**For this model, first test the straight course locally. If it fails the
threshold, compare both climbs locally.** This additional control matched
the exhaustive decision on all 800 scenes at both deadlines for 9,034
Genesis credits per deadline. The engine permits all those local assessments
in the same tick. The comparison says little about a processor limited to
one calculation at a time.

The fixed [protocol](PROTOCOL.md) preceded the trial at `f6b7e8f`. The
engine and scenario sampler are in `6f0701b`, the runner in `78d68f8`,
and the complete [primary report](report.json) in `8b785a1`. A separate
[matched control](MATCHED.md) was specified at `24f26da` after reviewing
the primary results. Its implementation at `09c9f73` produced [40 further
runs](matched.json) on the original scenes. This extra comparison explains
the costs and needs independent testing on new scenes.

## What the deadline changed

The same three agents received the same starting frame. They evaluated
holding course, raising the bird and raising the drone. The reference
preferred holding if separation stayed at least 0.85 m. Otherwise it
preferred the climb with the largest feasible minimum separation. Choosing
no feasible option counted as correct if the reference also found none.

The actual submission deadlines were two or three Genesis ticks. These
conditions scheduled the manoeuvre at 0.6 or 0.9 seconds plus the portal's
built-in 0.06 seconds. Every strategy within one condition faced the same
launch time. Every branch assessment incurred a reasoning and storage charge.

| Deadline | Strategy | Timely correct / 800 | Expired | Repaired | Spoiled | Sends | Credits |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | Simple local | 778 | 0 | 0 | 0 | 0 | 7,777 |
| 2 | Exhaustive local | 800 | 0 | 22 | 0 | 0 | 11,320 |
| 2 | Request | 381 | 419 | 0 | 397 | 1,676 | 10,291 |
| 2 | Deadline-aware | 800 | 0 | 22 | 0 | 1,600 | 12,920 |
| 2 | Additional matched local | 800 | 0 | 22 | 0 | 0 | 9,034 |
| 3 | Simple local | 784 | 0 | 0 | 0 | 0 | 7,777 |
| 3 | Exhaustive local | 800 | 0 | 16 | 0 | 0 | 11,320 |
| 3 | Request | 800 | 0 | 16 | 0 | 1,676 | 10,710 |
| 3 | Deadline-aware | 800 | 0 | 16 | 0 | 1,676 | 10,710 |
| 3 | Additional matched local | 800 | 0 | 16 | 0 | 0 | 9,034 |

Repairs and spoiled answers use the simple local rule as reference. At
two ticks, 419 tasks really expired while waiting to submit. Of those,
397 already had a correct local choice. The other 22 had a local error.
No strategy submitted a below-threshold manoeuvre as feasible in this grid.

The deadline-aware policy sent the two climb scores proactively at a tight
deadline. At three ticks it waited for explicit requests on the 419 scenes
where holding failed. Its 95% paired bootstrap intervals for extra correct
decisions per 40-scene world over the simple local rule were 0.75–1.45 and
0.50–1.10 respectively. It met the primary rule against simple local choice.
Exhaustive evaluation matched its decisions in both conditions.

The conditional request policy skipped 762 of 2,400 options whenever holding
already sufficed. The skipped set included 454 feasible climbs at two ticks
and 448 at three. These alternatives could matter for instruction even
when they do not change the preferred choice. The matched local policy
skipped exactly the same options. At three ticks the entire cost difference
of 1,676 credits came from paid messages. Complete branch coverage for an
instructor still requires exhaustive evaluation or proactive sharing.

## Scenes for the next review

Across 800 paired frames, 62 preferred decisions changed with launch delay.
In 57 scenes an earlier feasible climb became unavailable and neither climb
met the threshold. Five switched from raising the drone to raising the bird.
The counts of scenes with no feasible option were four and 61. All preferred
options agreed with the portal's refined search. The largest difference
between discrete and refined minimum separation was 6.952 mm.

For example, in world `flight-fork-v1-02`, zero-based scene 2, shift the
bird by (185, −75, −247) mm. The drone climb gave 1.178 m separation with
the earlier launch, falling to 0.821 m with the later one. In the same
world, scene 10, the preferred climb changed from drone to bird.
The report's `changes` array includes offsets and both sets of refined
gaps for all 62 cases. A follow-up can show both branches from one frame,
withhold the selected option and collect independent instructor judgements.
A separate test should cap simultaneous local calculations before drawing
conclusions about the value of distributing work.

These results concern a synthetic educational scene. They do not establish
physical flight safety, account for body sizes, or establish field latency.

## Reproduce

Use Node.js 22 or later, Python 3.12 and a local Eco repository containing
the pinned perception.js object. The runner reads that object through Git,
checks its digest and calls the original track and closestPass functions.

```sh
set -eu
npm ci --ignore-scripts
npm run check
root=$(mktemp -d)
dir=experiments/flight-fork
node "$dir/panel.mjs" "$ECO_REPO" "$root/evidence" run >"$root/observations.json"
node "$dir/panel.mjs" "$ECO_REPO" "$root/evidence" verify >"$root/verified.json"
cmp "$root/observations.json" "$root/verified.json"
node "$dir/matched.mjs" "$ECO_REPO" "$root/evidence" run >"$root/matched.json"
cmp "$root/matched.json" "$dir/matched.json"
python3 "$dir/audit.py" "$root/verified.json" "$root/evidence" "$root/matched.json"
node "$dir/analysis.mjs" "$root/verified.json" >"$root/report.json"
cmp "$root/report.json" "$dir/report.json"
```

The independent Python audit covered 161,901 events across all 200 runs.
It reconstructed deadlines, branch calculations, actual sends, credits
and decisions. The per-world grids contain squared micrometres, the refined
gaps are in micrometres and scene offsets are in millimetres. For choices,
0 denotes holding, 1 raising the bird, 2 raising the drone, a dash no
feasible option and x expiry. A tested-mask digit sums flags 1, 2 and 4
for the same three branches. Positions align across arms within each world.
The input panel contains 800 unique frames reused across policies and
deadlines. The 8,000 tasks are paired observations.
