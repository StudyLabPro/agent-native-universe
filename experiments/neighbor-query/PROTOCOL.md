# Can a targeted request repair more recognition errors?

Stage 2, ANU. This experiment follows the negative result for repeated task
referrals in [Genesis](../genesis-1/VISIBILITY.md). It asks whether one round
trip for missing evidence improves a disputed recognition. The verifier
scores the classification, including correct rejection of unfamiliar cues.

## Inputs frozen before the panel

Use MagicBrain commit `310b8866f0b8719d63615a15622215e3c4624a44`.
Follow scripts/masked_recall.py with NumPy 1.26.4, using its actual source
generator, corruptions, permutation, and direct classifier. Each library
has eight 128-bit stored templates, four near and four independent unknown
sources, and five noisy draws from each of the 16 sources. On the permuted
features, the last 32 are visible. Three peers independently hold positions
0–31, 32–63 and 64–95. The reader knows the ownership masks in advance.
Use a deterministic shuffle per library to break the source order.

- Primary panel: fresh libraries 30–49 seeded with [20261222, 2, library].
- Transfer check: previously reported libraries 10–29, analysed separately.
  Require exact agreement of all noisily observed bits, nested masks and
  direct scores at all four mask sizes with test.csv.gz, SHA-256
  `829de7373fe45b0b3e3d0181ff0a03c86799da7b71f4b79c205abc391a239c06`.
  Recover 224 correct known answers and 37 false accepts on unfamiliar
  signals without communication. No adaptation on either panel.

## Three paired Genesis arms per library

Run the paired-v2 logical engine with four agents, one reader and three
peers ordered by id. Three identical paid star links established at tick 1.
One memory_recall sample per tick 2–81, no new tasks thereafter, finish at
tick 85. Use default resources, costs, and pressure schedule. Each task
expires after three ticks beyond creation. Every score uses only visible
bits in both cue and templates. Choose the largest cosine (zero for zero
norm), breaking ties by lower template index. Reject below 0.909 with 32
bits and below 0.879 with 64 bits. Both thresholds were fixed in MagicBrain
on libraries 0–9. Rejection is the correct decision for an unknown source.

1. **Independent** claims and uses only the initial 32 bits.
2. **Targeted** sends one request at claim if the top score, floored to
   thousandths, is within 80 thousandths of 909 inclusive. Ask the peer
   whose 32 coordinates contain the most differences between the best two
   templates ranked on current evidence. Break ties by lower peer index.
3. **Random** uses exactly the same request gate. Choose among the three
   peers uniformly from the paired engine's policy stream, once per request.

In both messaging arms the contacted peer returns only its block of 32
measurements in a paid reply on the following tick. Recompute on 64 bits
when the reply becomes visible. No additional attempts. Every agent sees
only its own view of the data. No observation exposes the hidden label.
The reader executes at age one without a request or two with a reply and
submits on the next tick. Multiple different tasks can progress in parallel.
Require zero violations, exact pairing of admitted tasks and initial views,
identical request sets, one reply per request, evidence replay, attestation
and an independent recalculation of submitted decisions. Invalidate the
panel on mismatch. Keep unsuccessful evidence.

## Decision rule

For each arm count correct decisions in time, errors repaired relative to
independent, newly induced errors, false accepts on unfamiliar signals and
correct familiar answers. Report paid sends, latency, and the descriptive
count that would have met an age-two cutoff on these same traces. That
cutoff does not simulate a different scheduler. Report all 20 paired
library differences and the mean along with percentile 95% intervals from
100,000 resamples of whole libraries with replacement, nearest ranks,
stream `neighbor-query-v1-bootstrap`.

Recommend targeting on the fresh panel only if it repairs more errors than
random, has positive lower interval bounds on timely correct counts against
both random and independent, and does not increase false accepts over
independent. Treat any other result as insufficient to replace the local
rule. This tests one targeting heuristic and a logical service model,
without a claim about network latency, real sensors or other thresholds.
