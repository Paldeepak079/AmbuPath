# AmbuPath alert delivery audit

**21 December 2026** · Phase 2 review of the working tree based on `78b271ee3a21638cde5357f33af109ae6749c2dc`.

The review covers driver registration, automatic A1 alerts, the crew’s forward-targeting rules and their simulator. The [verification report](FINAL_REPORT.md) records the checks and their limits.

## Findings and corrections

| Finding | Evidence and resolution |
|---|---|
| Subscription storage | [Driver](apps/pwa/src/Driver.tsx) posts the browser subscription to `/civilians/me/push-subscription`. The [HTTP client](apps/web/src/client.ts) supplies the `/api/v1` prefix. [Authentication routes](apps/server/src/auth.ts) encrypt the subscription into `civilian_devices.push_endpoint_enc` for the authenticated device. [Realtime delivery](apps/server/src/realtime.ts) reads that same column by device ID. The base revision already used this endpoint and column. |
| Registration could fail silently | The initial screen allowed an anonymous subscription attempt before the driver had a session. The strict [request schema](packages/protocol/src/index.ts) also rejected the browser’s optional `expirationTime`. The button now requires registration and alert consent. A successful POST determines the saved state, and a driver who already granted permission can retry. |
| Duplicate service worker | [Vite](apps/web/vite.config.ts) builds the web app. [The app entry point](apps/web/src/main.tsx) registers [the root worker](apps/web/public/sw.js) at `/sw.js`. The additional worker URL from the draft had no corresponding served file. Chrome confirmed one registration with scope `/`. |
| Feature flag | An explicit `DRIVER_WEB_PUSH_ENABLED=true` and both VAPID keys are required to advertise server push and attempt A1 fallback. [Compose](compose.yaml) passes the setting to the app with a false default. |
| Duplicate A1 notifications | The earlier dispatch path attempted push after every targeted A1, including successful WebSocket sends. It now checks whether any recipient socket queued the alert. If none did, it checks the active consent and stored subscription before trying Web Push. |
| Misleading delivery records | Two live event inserts hard-coded `WS`. They now use the existing `channel` field for `WS`, `WEB_PUSH` or `NONE`. The [schema](infra/migrations/0001_init.sql) separates the transport from a display receipt. |
| Unverified simulator output | The draft contained duplicate exports, references to undefined variables and a parallel-street branch hidden by a generic geometry check. The CLI never invoked those functions. The [four cases](apps/sim/src/delivery-cases.ts) now exercise [the shared targeting logic](packages/core/src/ahead.ts) and fail the CLI on unexpected results. |
| Map verification | An initial value was missing from a React ref. The mobile fallback could position a marker over another marker after offsetting it from the ambulance. The [map overlay](apps/web/src/TrialMarkers.tsx) now accounts for previously placed markers. Browser tests cover both rendering modes. |

## Limits of the evidence

- Automatic staged alerts use [the alert engine](packages/core/src/engine.ts). The crew’s **Alert Vehicles Ahead** action uses [a stricter GPS and road check](apps/server/src/ahead.ts). S-1 through S-4 verify the crew targeting rules.
- The server selects drivers from live peers. A socket that fails after selection can trigger fallback. A driver already absent from the candidate set will not receive new alerts through this path.
- A successful WebSocket queue or push-service response does not establish that a phone displayed an alert. Phase 2 used a synthetic subscription. A later [Phase 3 check](reports/phase-3-phone-demo.md) recorded the provider response and the tester’s confirmation separately on a physical phone.
- Driver mode supports local device notifications with permission. The server flag controls Web Push, independently of that local permission.
- The prototype uses ES256 for signed alerts and VAPID authentication. The Web Push notification contains localized text and an alert tag, while the WebSocket carries the signed alert.
- Car display integration remains on the roadmap. The in-app dispatch workflow does not control signals or connect to an official 112/CAD feed. The corridor limits and live eligibility thresholds are unchanged.

## Review status

This document records local engineering checks. Field reliability, operating-system delivery behavior and deployment approval remain unverified.
