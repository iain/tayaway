# Sync Engine v2: spec candidates

Cases the launch work ran into that [spec.md](spec.md) doesn't state yet, or states wrongly. They wait here to be promoted into the spec, each with tests tagged by the ID it gets. Until then no test claims them, so the coverage report doesn't count them.

## A sync outcome never takes the user's place

**Proposed as a guarantee in the transparency area (10xx).** When a change settles, a reset applies or others' changes arrive, the user keeps their focus, their open editor and what they have typed but not saved. Sync may change what the page shows around them, never what they are in the middle of.

Found 2026-12-09: on a slow network an added item's request settled late (lost, then queued), and the add field took focus back. That closed, and saved, the editor of another item the user had started renaming (`TaskListCard.vue`; fixed, with unit tests in `TaskListCard.spec.ts`).

Tests to tag on promotion: those two unit tests, and the S-020 e2e (`scenario-lost-response-then-edits.spec.ts`), whose repeats caught it.

**And a scenario: keep working on one bar of signal while earlier changes settle.** The user adds, renames and ticks items in a quick run while each change takes seconds to settle, some lost and resent. Nothing they are doing is interrupted, and everything ends saved. An e2e under the standing impairment profile, like S-015.

## Deleted on my phone while my laptop missed a message

**Proposed as a scenario.** One device deletes a list; another device of the same user misses a message meanwhile (dropped, or the connection broke). Once both are quiet, the deleted list is gone from both and doesn't come back.

Found 2026-12-14 by the devices simulation (`frontend/src/test/sim/devices.sim.ts`, seed 1063373249): create on one device, pull, deliver to the other, delete there, drop a message to the first. The first device kept the deleted list. Under `SYNC-G-303` and `SYNC-G-301`; S-003 and S-020 cover deletes, but not a delete from another device combined with a lost message to this one. Needs an e2e on promotion (two contexts of one user, one offline across the delete, as `sync-other-device.spec.ts`).

## Multiple tabs rely on Web Locks

**A correction.** spec.md's decision table for OQ-7 says "a lock-free fallback where Web Locks are missing". That fallback lets every tab send, which the tab simulation showed is only safe with one tab open (a tab starting again resent another tab's create under a new number). `SYNC-G-901` holds because every supported browser has Web Locks: decision of 2026-12-14 in [launch-notes.md](launch-notes.md).

On promotion: state the platform assumption in the spec (supported browsers are the build's targets, Vite 8's default of Chrome 111, Firefox 114 and Safari 16.4, all with Web Locks; the app runs over HTTPS, where they're available), and describe the fallback as one tab only.

## How slow may a first load be on a bad network?

**An open question, not a known miss.** On the e2e `impaired` profile (150 ms latency plus jitter, 10% of requests lost, 2% of socket messages followed by a 3 s stall) a first load took just over 10 s: two lost requests retried quickly, then two 3 s stalls on a socket that stayed open. `SYNC-G-1006` calls a connection stalled only after two missed heartbeats (about 20 s), so the client was right by the spec to wait. But nothing tells the user how long a first load may take on one bar of signal (S-015, S-016).

On promotion: measure first loads under the profile (median and worst over many seeds) before choosing a bound; consider whether a stalled first pull should be retried on a fresh socket sooner than the heartbeat rule allows.
