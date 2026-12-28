# ADR 0003 — Host-authoritative online play with full-state broadcast

**Status:** Accepted (Phase 3, survived the transport replacement)
**Context:** [Phase 3 — WebRTC and the NAT wall](../phases/03-webrtc-failure.md)

## Context

Online play needs a source of truth. Options range from a server I operate,
to peer consensus, to one player's client as authority. Constraints: static
site on GitHub Pages, no backend budget or appetite for operating one,
2–12 players, turn-based, state is a few KB, hands are public information,
deck order is the only secret.

Separately: when state changes, guests need updates — as diffs/events, or as
complete snapshots.

## Decision

**The host's browser tab is the authority.** The engine, including deck
order, exists only there. Guests send intents (hit / stay / choose target);
the host validates each against authoritative state (turn ownership, pending
decision ownership, legal targets), applies the engine, and broadcasts.

**Broadcasts are full public state**, every time: `toPublicState` strips the
deck to `deckCount`. No diffs, no event protocol. The protocol layer
(`src/game/protocol.ts`) depends only on a `TransportConnection` interface,
so the transport underneath can be replaced without protocol changes — which
is exactly what happened in Phase 4.

## Alternatives considered

- **Server authority.** Fixes host cheating, host-tab single point of
  failure, and enables rejoin/persistence. Costs hosting, deploys, uptime,
  abuse handling. Right answer at product scale; wrong cost for a family
  card game. Kept as the documented scaling path.
- **Peer consensus / replicated engine on every client.** Every client would
  need deck order to simulate, destroying secrecy; consensus on RNG and
  ordering adds distributed-systems complexity for zero user benefit.
- **Diff/event broadcast.** Saves bandwidth nobody needs saved; adds desync
  failure modes (missed event, version skew) and a resync protocol. Full
  snapshots are self-healing: any missed message is repaired by the next.
- **Guest-side prediction.** Latency is already human-scale; prediction adds
  rollback complexity to hide a broker hop nobody can feel.

## Consequences

- Guests cannot cheat: no deck order on the wire (asserted in protocol
  tests), illegal intents rejected host-side, controls absent from the DOM
  when it is not your turn.
- The host *can* cheat (modified client, stacked deck) and the host tab is a
  single point of failure: close it and the room ends; guests get a clear
  host-left message via transport presence. Trust-your-friends model,
  documented honestly.
- Bandwidth per action is a few KB × ≤11 guests. Irrelevant at turn-based
  rates; would need revisiting for real-time play.
- Reconnection, if added later, is easy on the client side: one snapshot
  resyncs a guest completely. Identity/persistence remain server problems.
- The transport interface seam made the WebRTC→MQTT replacement a one-file
  swap. This ADR's decisions outlived the transport they were first shipped
  on.
