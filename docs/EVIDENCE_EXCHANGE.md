# Versioned local evidence

The [example in the README](../README.md#conflicting-observations-and-corrections)
starts with two observers disagreeing on cell 3. Both detect the conflict in
round 1. In round 2 the second observer retracts its report. The first
observer's report still applies. The two disconnected agents never see the cell.

## Inputs and time

The package root exports the asynchronous `exchangeEvidence` function and
the types `EvidenceRequest`, `EvidenceEvent`, `EvidenceTransfer` and
`EvidenceTrace`. Each call creates four agents in a fresh local `Universe`.

- `events` contains the initial records. Each record has exactly the fields
  `source` (0–3), `cell` (0–24, row-major), `version` (positive JavaScript safe
  integer), and `value` (-1 or 1 for an observation, 0 for a withdrawal).
- `edges` is a fixed list of unique undirected pairs `[i, j]` with
  `0 <= i < j < 4`. Each pair uses a real local `LinkProtocol`.
- `rounds` is an integer from 0 through 64. The optional `arrivals` is an array
  of event batches, at most one per round. Batch `arrivals[r - 1]` is applied
  locally at each source before round `r`. Use an empty batch for a delay.
  Missing trailing batches are empty.

Each round allows one turn in each direction per link. Discovery, protocol
adaptation and lifecycle review are off. All participants finish sending
before anyone merges incoming deltas. A record can advance one edge per round.
With successful exchanges, fixed edges and no further updates, all agents in
a connected component have the same latest evidence within its diameter.

## Stopping at a barrier

An optional second argument of type `EvidenceStopAfter` can make a synchronous
or asynchronous decision. The caller can, for instance, wait for a controller
over IPC. This example imposes a hard limit of one exchange round.

```js
const trace = await exchangeEvidence(request, async frame => frame.round === 1);
```

The callback receives a detached `EvidenceFrame` after round zero and every
completed round, including the last. Its `states[i]`, `conflicts[i]` and
`evidence[i]` are copies of agent `i`'s readout in that round. Its
`totalBytes` and `totalMessages` count traffic through that barrier. Changes
to the frame cannot affect the trace or subsequent rounds.

The exchange waits for the decision before applying the next batch or
starting the next link turns. Returning `true` ends the loop immediately,
so the returned trace contains only completed rounds. Stopping at zero
produces one snapshot and no transfers. Returning `false` continues.
Exceptions, rejected promises and non-boolean decisions abort the call.
The controller sees all four local snapshots. A controller evaluating local
decisions should restrict each decision to the appropriate agent's data.
No observed conflict yet does not imply all potential sources have arrived.
Check the expected source coverage and account for any future arrivals
before declaring the readout complete.

## Local merge and visibility

Each agent stores one register per (source, cell). The higher version wins
within that register only. Equal versions combine their sets of reported values.
Taking the maximum version and unioning tied sets gives the same outcome
regardless of input order, grouping or repetitions. A withdrawal stays in the
register so a late older observation cannot restore it. Another source's
version has no bearing on this choice.

The readout ignores a register containing only a withdrawal. A unique active
sign gives the visible cell. Opposite signs produce a conflict even when one
sign has a majority. A withdrawal tied with a sign at the same source and
version also produces a conflict until a higher version resolves the tie.
Both unknown and conflicting cells display zero. Only conflicting cells
appear in `conflicts`. Agents forward registers, never the readout or a guess.

`states[r][i]` holds 25 cell values, `conflicts[r][i]` lists the conflicting
cell indices in ascending order and `evidence[r][i]` contains the latest
records including tied values and withdrawals. Index zero is the initial
source-local state. These snapshots belong to the caller observing the run.
Agents receive only their local data and the updates traversing their links.

The `projectBoundaryState` and `suggestProtocolPatch` callbacks receive a
`PeerView`. It contains the peer's `id`, `lifecycle` and a copy of the last
projection shared on this link as `exposedState` (initially `{}`). A callback
that needs additional peer data must arrange to share it explicitly. The
callback still sees its own `self` snapshot and the link history. The host
retains administrative snapshot access. This is an in-process visibility
rule. It cannot isolate untrusted callback code from host references it
already holds. The caller is responsible for truthful inputs and source
identity. The experiment has no source authentication or ground-truth oracle.

## Transfer accounting

For round `r >= 1`, inspect `transfers[r - 1]`. Every successful
`boundary_synchronized` event generates one row containing `from`, `to`,
`wire` and `bytes`. The receiver parses `wire`, the compact JavaScript
`JSON.stringify` of the committed state revision's delta. The UTF-8 byte
length includes the side envelope, keys, punctuation and changed registers.
For example, `{"left":{"3":[1,1]}}` occupies 20 bytes. Keys encode
`25 * source + cell`. Each pair is `[version, mask]`, using bits 1 for -1,
2 for +1 and 4 for a withdrawal. Each receiver processes transfers in
ascending sender order for repeatable accounting.

- `messages` and `bytes` give per-round row counts and byte sums.
  `totalMessages` and `totalBytes` cover the run.
- `duplicates` counts incoming registers already included at equal version.
  `stale` counts older incoming registers. Both count per register per round,
  even when one transmission contains several registers. Both consume bytes.
- Repeated input is merged locally. A turn with no changed projection sends
  no delta. The counts exclude trace metadata such as `from` and `to`,
  control actions, transport headers and retransmission by a network stack.
  No physical network is involved.

In the README example the four rounds send 5 deltas totaling 116 bytes.
The receiver sees two duplicate registers and one stale register. The final
round has no transmissions. Run
`npm run build && node --test test/evidence-exchange.test.mjs` to verify
propagation against shortest paths on all 64 four-agent graphs and check
corrections, withdrawals, ties, repeated routes, byte counts and peer views.
