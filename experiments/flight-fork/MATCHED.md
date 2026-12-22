# Supplementary check of the cost comparison

This is a post hoc control proposed after reading the fixed 160-run primary
report in `8b785a1`. Preserve those runs and their decision rule. In that
comparison exhaustive local scoring always evaluates both climbs. A request
only tests them if the straight course misses the threshold. A lower total
cost for requesting could be entirely explained by omitting work.

Use the same 20 worlds, recorded flight grid, offsets, launch delays,
agent resources, link costs and a new local policy. At arrival assess
holding. If insufficient, evaluate both climbs locally in that same tick.
Charge the same reason and store per assessment. Follow the same claim,
execution and submission timing as local exhaustive scoring.

Run all 40 cells and verify the original exposure and configuration hashes.
Compare correctness, expiry, credit spend, messages and missed branches
against each primary arm. Require exactly the same assessed branches as
the request arm on every case. Expect 1,676 fewer credits than requests
at three ticks if both methods submit all tasks, because all 1,676
message charges disappear. Reject that explanation if the cost delta or
timely answers differ under otherwise matched local branch work. Report
the two-tick results separately. Do not extrapolate the result to agents
with a local capacity limit on branch calculations.
