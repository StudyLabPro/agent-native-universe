# Which flight alternatives arrive in time?

ANU stage 3. Roadmap basis
`5cfcc83dc34a2f74a3abfd99914a7ea1ab4afd3d8f80cb4a3be5128adc548b1c`.

The [neighbor experiment](../neighbor-query/README.md) at `2727e0a` counted
596 correct replies by age two versus 995 local decisions on the same traces.
Here the engine enforces both deadlines. MagicBrain's prior sensor study at
`5ed97f76208b24c6a7716a0ac8405d35791cd194` found extra false acceptances
when reconstructing missing observations. Keep a direct control, record
damaged decisions separately from repairs, and leave absent branches unknown.

## Scene and reference

Use Magic Science `apps/magic-science/static/perception.js` from Eco revision
`6bd3f0a7e7680fd5e6443dcf29efbb490ee81d9b`, SHA-256
`966b91faffd60d8d202b89f04a8412b88f56b8c572a7b9223c82b7a9ba6c0cbe`.
Sample its actual bird and drone tracks at 241 times including both endpoints
of 3.6 seconds. Use hold, bird climb and drone climb in that order. Compare
centre separation with the scene threshold 0.85 m. This is an educational
simulation, without physical object sizes, wind, sensor error or field data.

Use 20 independent ANU random streams named flight-fork-v1-01 through
flight-fork-v1-20. Each generates 40 scenes by shifting the bird's x, y and z
position in integer millimetres uniformly over ±750, ±1,250 and ±850. The
roster, snapshot sequence and initial resources match across all policies.
Shift neither the drone nor the elapsed time. Compare the same 800 scenes at
each deadline. Launch is scheduled at a common time per condition. One
logical tick represents 0.3 seconds of delay, hence pass 0.6 or 0.9 s to
the portal function, retaining its internal 0.06 s ramp offset. There is
no bonus for a response before launch.

Round the unshifted bird-minus-drone coordinates to micrometres on the grid.
The oracle exhaustively scores all three branches over the 241 points, then
prefers holding course when feasible. Otherwise prefer the feasible climb
with greatest minimum squared separation, bird first on ties. Report no
feasible option if all fall below threshold. Audit every tested branch with
integer arithmetic outside the engine. Also compare the discrete choice
against the portal's refined closestPass on the unrounded paths. Keep any
discrepancy. The grid defines the task and is not a continuous-time guarantee.

## Four policies and actual deadlines

Run 160 paired-v2 Genesis cells, three agents, 45 ticks, default costs,
resources and pressure schedule. Create two identical paid links at tick 1.
Admit one concurrency task per tick 2–41. All agents see the common scene
at arrival. N0001 claims each task and tests holding, N0002 can evaluate
the bird climb and N0003 the drone climb. Charge one reason and one store
per branch assessment, including local assessments, plus normal claim,
execution, submission, connection and communication costs. An agent can
process multiple tasks in one tick subject to the resource budget.

1. **Local.** When holding fails, evaluate one more branch. Raise the bird
   if its initial vertical offset is nonnegative, otherwise raise the drone.
2. **Exhaustive local.** N0001 evaluates all three alternatives in one tick.
   This strong control makes Genesis parallel local actions explicit.
3. **Request.** When holding fails, request both climbs in paid messages.
   The recipients compute on the same snapshot and return their own
   measurements when the requests arrive. At age two the coordinator
   receives the replies and executes. Submission at age three is only
   possible under the three-tick deadline. Retain actual expiries.
4. **Deadline-aware.** For a two-tick deadline both peers compute and send
   immediately on observing the scene. For three ticks use the request rule.
   Each sent alternative is paid even if the local branch suffices.

Without a round trip the reader executes at age one and submits at age two.
A correct answer is a timely submission matching the exhaustive oracle. For
each policy and deadline count expired decisions, untested alternatives,
untested feasible alternatives, corrected and spoiled local decisions,
false clearances, paid messages and credits. Count safe branches whose
scores never informed a timely decision separately. Preserve each scene's
outcome, including flips attributable to the two launch delays.

Report 95% paired intervals for the mean gain in correct decisions per world
by resampling 20 worlds with replacement 100,000 times, nearest ranks,
stream flight-fork-bootstrap-v1. Recommend distributed evaluation over the
simple local rule only if both lower bounds are positive, no local successes
are spoiled and there are no false clearances. Prefer exhaustive local if
it matches timely performance at lower cost under both deadlines. Invalidate
an unmatched panel, resource violation, unverifiable replay, missing branch
receipt or failed independent audit. Use new seeds for later policy changes.
