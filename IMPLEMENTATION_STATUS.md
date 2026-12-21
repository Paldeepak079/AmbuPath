# AmbuPath implementation status

Updated 21 December 2026. See the [verification report](FINAL_REPORT.md) and [audit findings](AUDIT_REPORT.md).

## Driver and vehicle alerts

| Capability | Status | Behavior |
|---|---|---|
| User phone pop-up | Implemented in the prototype | Signed A1, A2 and A3 alerts travel by WebSocket. Optional A1 Web Push fallback is **off by default**. Browser permission also permits local notifications while the app is active. |
| Driver subscription | Implemented | A registered driver can grant permission or refresh an existing subscription. The authenticated endpoint stores it encrypted in `civilian_devices.push_endpoint_enc`. |
| Android Web Push display | Verified on one phone | [Phase 3 tests](reports/phase-3-phone-demo.md) confirmed visible banners in the foreground, in the background and with the tab closed after the site’s Android notification channel was set to High. |
| A1 Web Push | Opt-in | Requires `DRIVER_WEB_PUSH_ENABLED=true`, both VAPID keys, a subscription and current alerts and location consent. The server uses it when a targeted A1 cannot be queued over WebSocket. [Setup instructions](README.md#driver-notifications) |
| Crew-triggered forward alert | Implemented | A high-priority A2 uses the active WebSocket and a short-lived signed alert. The crew sees confirmed and unconfirmed counts. |
| Delivery records | Implemented for staged events | `alert_events.channel` records `WS` for a queued socket message, `WEB_PUSH` for a push service that accepted the request, or `NONE` if neither succeeded. Client receipts are separate. |
| Car display pop-up | Roadmap | The prototype has no Android Auto, CarPlay, head-up display or OEM infotainment adapter. |

A driver must still be in the live candidate set for a new alert decision. Web Push cannot track a disconnected driver. Background behavior also depends on browser and operating-system policy.

## Targeting and simulation

The [automatic alert engine](packages/core/src/engine.ts) uses a nominal 300-second A1 lead. The adaptive A2 corridor uses a 25-second action window with traffic and accuracy adjustments. Its lower bound is 200 m. Its normal cap is 300 m, with a default extended cap of 500 m on fast roads or above 12 m/s. A3 applies at a gap of at most 100 m or a time to reach of at most 10 seconds when eligible.

The [crew targeting rules](packages/core/src/ahead.ts) require a fix younger than eight seconds, at most one second in the future, accuracy within 10 m, speed of at least 1.39 m/s, and a heading within 30° of the local route. A driver must be ahead beyond the combined position uncertainty, inside the corridor, within 7 m of the route and clear of a closer mapped street.

| CLI check | Input | Required result |
|---|---|---|
| S-1 | Opposite heading | `dropped-heading` |
| S-2 | Closer parallel street inside the lateral tolerance | `dropped-parallel-street` |
| S-3 | One metre beyond the computed corridor | `dropped-geometry` |
| S-4 | Eight-second-old fix with good accuracy | `dropped-stale` |

These codes describe targeting decisions. The CLI saves them in `.artifacts/scenarios.json` without creating live alert records or contacting phones.

## Other boundaries

- **Identity and signing.** The prototype uses device-bound activation and ES256 signatures. Dispatch assignment and approval occur within AmbuPath.
- **Data sources.** Routing uses self-hosted OSRM with OpenStreetMap geometry. The simulator labels its traffic and measurements as simulated. An official 112/CAD feed and automatic signal control are outside this implementation.
- **Fallbacks.** Authenticated SMS frames support operational workflows. Civilian registration collects no phone number and has no SMS fallback. Native FCM/APNs and vehicle-to-everything integrations remain outside the prototype.
