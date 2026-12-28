# ADR 0004 — MQTT relay transport over WebRTC peer-to-peer

**Status:** Accepted (Phase 4, replaces the Phase 3 transport)
**Context:** [Phase 3 — WebRTC and the NAT wall](../phases/03-webrtc-failure.md),
[Phase 4 — The MQTT relay](../phases/04-mqtt-relay.md)

## Context

Online play shipped on PeerJS WebRTC data channels. Live cross-household
testing failed in both directions: host lobby healthy, guest join timing out
with "could not find room." Root causes, in sequence: PeerJS defaults are
STUN-only, which cannot traverse symmetric NATs without a TURN relay; adding
public OpenRelay TURN endpoints still failed because the widely documented
static credentials are stale — Metered now requires signup and an API key.

The acceptance criterion — two households on different networks can play —
was not met. Traffic is turn-based JSON, a few KB per action. The protocol
layer already depended only on a `TransportConnection` interface.

## Decision

Replace peer-to-peer with **relayed MQTT over secure WebSockets** through
public brokers (`src/game/mqttTransport.ts`). Both browsers connect
*outbound* to a broker; the broker forwards envelopes on room-code-namespaced
topics; the host stays authoritative. Presence, collision detection, and
disconnect handling use MQTT retained messages and last wills. Guests cycle
the broker list until welcomed, guaranteeing host and guests meet on a shared
broker. Errors are typed: broker-unreachable vs room-not-found vs room-taken.

## Alternatives considered

- **Paid/free-tier TURN with real credentials.** Keeps WebRTC; embeds
  extractable credentials in a public static site, inherits quota and
  key-abuse risk, and retains full NAT-traversal complexity for KBs of JSON.
- **Self-hosted backend (WebSocket rooms service).** The product-scale
  answer; real operating cost and abuse surface for a casual game. Documented
  as the scaling path, not adopted now.
- **Hosted realtime services (Firebase/Supabase-style).** Viable; adds an
  account, SDK weight, and vendor coupling. MQTT public brokers needed no
  account and matched the pub/sub shape of the protocol directly.
- **Keep WebRTC, add more STUN/TURN endpoints.** Treats the symptom; the
  failure was credential rot in free infrastructure, which more endpoints do
  not fix.

## Consequences

- Cross-household connectivity verified live (phone host vs cloud guest,
  full round synced, Dec 28 2026). Outbound connections sidestep NAT
  traversal entirely.
- Privacy/availability trade: public brokers have no SLA; the operator and
  anyone who knows the room code can read game messages. Code is the only
  secret. Documented in README; acceptable for casual play only.
- Bundle grows to ~608 kB, mostly MQTT.js. Code-splitting online mode is
  known, documented debt.
- Failure modes became typed and diagnosable from UI text — which is how the
  subsequent port-blocking issue was identified immediately (ADR 0005).
- Engine, protocol, UI, and their tests unchanged. The transport seam from
  ADR 0003 contained the blast radius to one adapter and one dependency.
