# Sync Engine v2: spec candidates

Cases the launch work ran into that [spec.md](spec.md) doesn't state yet, or states wrongly. They wait here to be promoted into the spec, each with tests tagged by the ID it gets. Until then no test claims them, so the coverage report doesn't count them.

## How slow may a first load be on a bad network?

**An open question, not a known miss.** On the e2e `impaired` profile (150 ms latency plus jitter, 10% of requests lost, 2% of socket messages followed by a 3 s stall) a first load took just over 10 s: two lost requests retried quickly, then two 3 s stalls on a socket that stayed open. `SYNC-G-1006` calls a connection stalled only after two missed heartbeats (about 20 s), so the client was right by the spec to wait. But nothing tells the user how long a first load may take on one bar of signal (S-015, S-016).

On promotion: measure first loads under the profile (median and worst over many seeds) before choosing a bound; consider whether a stalled first pull should be retried on a fresh socket sooner than the heartbeat rule allows.
