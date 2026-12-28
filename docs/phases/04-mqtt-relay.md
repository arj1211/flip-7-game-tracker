# Phase 4 — The MQTT relay: outbound connections and port 443

*Part 4 of a four-part build story. Previously:
[WebRTC and the NAT wall](03-webrtc-failure.md).*

## The goal

Same requirement as Phase 3, now with scar tissue: two households, different
networks, join by room code, play a full game in sync. Plus the constraints
Phase 3 taught me: no dependence on a single free service behaving, failures
must be distinguishable from the UI, and the fix must not touch the engine,
protocol, or UI that already worked.

## Design: relay, don't traverse

The insight from Phase 3 is that peer-to-peer was solving a problem I do not
have. Flip 7 online is turn-based, messages are a few KB of JSON, latency
budget is human. What I need is not a direct path between households; I need
*any* path, and the most reliable path out of a household network is an
outbound connection — the direction every web page already uses.

So: **MQTT over secure WebSockets through public brokers**
(`src/game/mqttTransport.ts`, 574 lines, MQTT.js). Host and guests each
connect outbound to a broker; the broker forwards envelopes; the host remains
the authority. The protocol layer (`HostSession`/`GuestSession`) and its
tests did not change at all. PeerJS was deleted.

### Topics and envelopes

```text
flip7/v1/<CODE>/to-host                  guests → host
flip7/v1/<CODE>/to-guest/<guestId>       host → one guest
flip7/v1/<CODE>/host-presence            retained online/offline (+ host LWT)
flip7/v1/<CODE>/guest-presence/<guestId> online/offline (+ guest LWT)
```

Protocol messages ride inside an envelope `{ v: 1, from, kind, body }`, so
routing metadata (which guest sent this) never pollutes the protocol types.
Decoding is defensive: wrong version, missing `from`, unknown kind, or a body
that fails `isMessage` → dropped. On a public broker, your topics are
writable by strangers; treat every payload as hostile until validated. The
host then validates intents against game state anyway — two layers, because
the envelope layer and the rules layer have different threat models.

QoS 1 (at-least-once) for game messages. Duplicates are safe by design:
intents are validated against current state, so a redelivered intent from a
previous turn is out-of-turn and dropped. Idempotence through validation,
not through deduplication bookkeeping.

### Presence from broker primitives

MQTT gives me three primitives that map exactly onto room lifecycle:

- **Retained messages** — the host publishes retained `online` presence.
  Anyone subscribing later immediately learns the room exists. This doubles
  as the room-code collision check: before claiming a code, listen ~900 ms
  on its host-presence topic; a retained `online` means taken, retry with a
  fresh code (up to 8 attempts).
- **Last will (LWT)** — each client registers a will the broker publishes if
  the connection drops ungracefully. Host will → retained `offline` →
  guests see "host left." Guest will → guest-presence `offline` → host
  auto-stays that player and marks them disconnected. No application
  heartbeats, no polling, no timers to tune.
- **Explicit clean-exit messages** — closing a tab properly publishes
  leave/offline first, so clean exits are instant instead of waiting for
  keepalive expiry.

### Broker cycling: the same-broker guarantee

A relay design has one obvious failure: host on broker A, guest on broker B,
silence. The fix is asymmetric and simple. The host takes the first broker
that connects and where its code is free. The guest **cycles the broker
list**, sending its join on each and waiting for a welcome before trying the
next. Whichever broker the host landed on, the guest eventually knocks on
that door — provided at least one broker is reachable from both households.
With four brokers across two port classes, that proviso is close to free.

Errors are typed, per Phase 3's lesson: `BrokerUnreachableError` (no broker
answered — your network), `RoomNotFoundError` (broker fine, no host — wrong
code or host left), `RoomTakenError` (collision, retry internally). The UI
says different, accurate things for each.

## What failed next: ports

First live test of v2.1.0: host on a phone created a room fine. Guest on a
restrictive network got **"Could not reach the relay service"** — the new
typed error doing its job. The brokers then in use listened on WSS ports
8084 (EMQX) and 8884 (HiveMQ), and that network blocked outbound connections
to nonstandard ports. A household on a school, work, or locked-down ISP
network would hit exactly this.

The fix is almost embarrassingly simple: **try port-443 brokers first.**
443 is HTTPS; networks that block it block the web. Final order:

1. `wss://iot.coreflux.cloud:443/mqtt` — Coreflux public, anonymous
2. `wss://public:public@public.cloud.shiftr.io:443/mqtt` — Shiftr public,
   documented shared credentials
3. `wss://broker.emqx.io:8084/mqtt` — EMQX fallback
4. `wss://broker.hivemq.com:8884/mqtt` — HiveMQ fallback

Each candidate was verified live before inclusion — two-client
publish/subscribe round-trip, retained-message behavior, and last-will
delivery, via `scripts/mqtt-smoke.mjs`, which now tests every configured
broker and reports per-broker OK/fail with latency. Candidates that failed
verification were excluded with evidence: Eclipse's 443 broker was dead
(repeated connack timeouts), Mosquitto's test broker offered no port
advantage, flespi requires an account token. Broker cycling meant the
reorder was a one-line list change plus README; no logic moved. See
[ADR 0005](../adr/0005-port-443-brokers.md).

## Verification: the acceptance test, finally

Dec 28, 2026, deployed v2.1.1: host on a phone network, guest on a cloud
browser — different networks, the setup that failed twice under WebRTC and
once under nonstandard-port MQTT.

- Guest joined in seconds; lobby showed both players with correct
  HOST/YOU markers.
- Alternating Hit/Stay turns synced identically on both sides at every
  step, including projected totals.
- Round summary matched exactly (16 vs 14); round 2 dealt fresh with totals
  carried over.

That test — not the 74/74 unit/integration tests, not the 5/5 e2e — is the
one that closed the requirement. The automated suite's job is regression
protection; the acceptance criterion is a network property, and only a real
cross-network run can verify it.

## Tradeoffs, honestly

**What the relay costs:**

- **Privacy.** Public brokers are anonymous shared test services. The
  operator, and anyone who knows or guesses the 5-character room code, can
  read names, hands, and scores. The code is the only secret. I state this
  in the README in plain language. For a family card game, acceptable; for
  anything sensitive, disqualifying.
- **Availability.** No SLA. If all four brokers are down or block the app,
  online play is down, and the error message says so. Broker diversity
  (four operators, two port classes) is mitigation, not a guarantee.
- **Bundle size.** MQTT.js is most of the ~608 kB JS bundle, paid by every
  visitor including tracker-only users. Code-splitting online mode behind a
  dynamic import is the known fix; an earlier attempt broke a jsdom UI test
  and I reverted it rather than fight test infrastructure mid-fix. It stays
  on the list, documented rather than hidden.
- **Host tab is still a single point of failure.** Relay fixed connectivity,
  not authority placement. Host closes the tab, room ends. No rejoin, no
  persistence, no accounts.

**What it buys:**

- Cross-household connectivity with zero infrastructure I operate, zero
  credentials of mine in the client, and zero NAT traversal.
- Failure modes that are visible and typed instead of silent timeouts.
- A transport that is one file behind an interface. The day I want my own
  WebSocket server, `mqttTransport.ts` is replaced and nothing above it
  changes. The scaling path in [architecture](../architecture.md#scaling-path)
  is a sequence of swaps, not a rewrite.

## Performance notes

Join latency is dominated by broker connect + one round trip: seconds worst
case when cycling, near-instant when the first broker answers. Turn latency
is one broker hop each way for a few KB — imperceptible at human pace. The
smoke script's round-trips from a proxied VM ran ~1.5–1.8 s including
connect; in-browser play felt immediate. If this were a real-time game, the
relay hop and public-broker geography would matter. It is not, and pretending
otherwise is how Phase 3 happened.

## Lessons

1. **Outbound is the universal solvent for NAT.** If both sides dial out to
   a relay, household network topology stops mattering.
2. **Port 443 is a feature.** Any client-side connection that can look like
   HTTPS should. Nonstandard ports are a compatibility tax you pay in
   exactly the networks you cannot test from your desk.
3. **Verify free infrastructure live, per candidate, with evidence.**
   Round-trip, retained, and last-will checks before a broker earns a place
   in the list; a smoke script in the repo so re-verification is one command.
4. **Typed errors pay for themselves immediately.** The port-blocking
   failure was diagnosed from the UI string. Phase 3's conflated error cost
   a debugging cycle; Phase 4's taxonomy cost an afternoon to build and
   saved it back on first use.
5. **The acceptance test is part of the architecture.** "Two households can
   play" was a requirement with a test I could run. Writing it down as a
   criterion — and refusing to call the feature done until it passed live —
   is what separated Phase 4 from Phase 3.
