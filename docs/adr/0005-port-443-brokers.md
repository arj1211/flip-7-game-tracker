# ADR 0005 — Port-443 brokers first

**Status:** Accepted (Phase 4, v2.1.1)
**Context:** [Phase 4 — The MQTT relay](../phases/04-mqtt-relay.md)

## Context

The first MQTT release used EMQX (WSS 8084) and HiveMQ (WSS 8884). Live
testing: host on a phone created a room; guest on a restrictive network got
"could not reach the relay service" — outbound connections to nonstandard
ports were blocked. School, work, and locked-down ISP networks do this
routinely. The typed error from ADR 0004 made the cause obvious immediately,
which was the taxonomy paying for itself.

## Decision

Order the broker list **port-443 first**, nonstandard ports as fallbacks:

1. `wss://iot.coreflux.cloud:443/mqtt` — Coreflux public, anonymous
2. `wss://public:public@public.cloud.shiftr.io:443/mqtt` — Shiftr public,
   documented shared credentials
3. `wss://broker.emqx.io:8084/mqtt` — EMQX fallback
4. `wss://broker.hivemq.com:8884/mqtt` — HiveMQ fallback

Guest broker-cycling (ADR 0004) already guarantees host and guests meet on
any mutually reachable broker, so ordering is purely about which door gets
knocked on first. Every candidate must pass live verification before
inclusion: two-client publish/subscribe round-trip, retained-message
behavior, and last-will delivery, via `scripts/mqtt-smoke.mjs` (kept in the
repo; tests all configured brokers and reports per-broker results).

Candidates rejected with evidence: Eclipse's 443 broker (dead — repeated
connack timeouts), Mosquitto test broker (nonstandard port, no advantage),
flespi (requires account token).

## Alternatives considered

- **Single 443 broker.** Simpler; single point of failure on a free service
  with no SLA. Diversity across operators and port classes is cheap
  insurance given cycling already exists.
- **Tunnel everything through 443 to one provider I control.** That is a
  backend again; see ADR 0004.
- **Detect blocked ports and warn.** The cycling already routes around the
  block silently. A warning without a remedy is noise.

## Consequences

- Restrictive networks connect on the first or second broker; unrestricted
  networks also land on 443 brokers, which verified healthy (retained + LWT
  confirmed on both).
- Shiftr's shared public credentials ship in client code. They are the
  provider's documented public credentials, not mine; abuse of them is the
  provider's rate-limiting problem, and broker diversity bounds the impact.
- Public-broker caveats from ADR 0004 unchanged: no SLA, operator visibility,
  room code as only secret.
- Cross-network acceptance test passed on v2.1.1. General rule recorded:
  any client-side connection that can look like HTTPS should.
