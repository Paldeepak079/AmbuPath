# AmbuPath Phase 2 verification report

**21 December 2026** · Local Windows verification · Base revision `78b271e`

The production frontend built successfully. The simulator executed and asserted all four targeting cases. Driver opt-in reached the authenticated subscription endpoint, and PostgreSQL stored encrypted subscription data. Phase 2 used a synthetic subscription. The subsequent [Phase 3 phone check](reports/phase-3-phone-demo.md) verified visible notifications on Android.

## Build and test results

| Check | Result |
|---|---|
| Environment | Node.js 24.11.1, npm 11.6.2, pnpm 10.33.0 and Vite 7.3.8 were available. The public npm registry responded to `npm ping`. |
| Dependency check | `pnpm install --frozen-lockfile --prefer-offline` found all seven workspace projects up to date. No lockfile changes or global installs were necessary. |
| TypeScript and ESLint | `pnpm typecheck` and `pnpm lint` passed. |
| Unit and property tests | `pnpm test` passed 79 tests across six files. Coverage includes the flag, missing keys, A1-only fallback, socket backpressure and targeting. |
| Production build | `npm run build` passed. Vite bundled the web app and included `/sw.js`. Rollup ignored two misplaced annotations in Zod dependency comments. |
| Simulator | `pnpm sim` passed on the bundled Delhi OSRM data with seed 42. Nine benchmark scenarios and 24 parameter sweeps reported zero duplicate and zero invalid alerts. |
| API integration | The integration suite passed against disposable PostgreSQL/PostGIS and Redis instances. It rejected anonymous and staff subscription requests, accepted a registered driver, checked for encrypted storage and confirmed erasure. |
| Browser regression suite | All 10 Playwright tests passed, including the isolated crew alert, replay and duplicate suppression, both mobile map modes, accessibility, and registration and erasure. |

## Simulator evidence

The [CLI](apps/sim/src/cli.ts) loads the Sansad Marg route from OSRM. The [case generator](apps/sim/src/delivery-cases.ts) first confirms that a fresh, forward-facing driver is eligible. It then varies one input per case and evaluates the same targeting code used by the crew action.

| Case | Variation | Observed result |
|---|---|---|
| S-1 | Heading reversed by 180° | `dropped-heading` |
| S-2 | Driver on a synthetic parallel street about five metres east | `dropped-parallel-street` |
| S-3 | Driver one metre beyond the adaptive corridor | `dropped-geometry` |
| S-4 | Fix aged to eight seconds, with accuracy still at 3 m | `dropped-stale` |

The CLI exits with an assertion error on a mismatch. It writes `deliveryCases`, benchmark data and sweeps to `.artifacts/scenarios.json`. These are modeled eligibility results with no external delivery.

## Browser opt-in check

A separate headless Chrome session exercised the built frontend and a loopback server with temporary VAPID keys. The test stubbed permission, geolocation and the browser push subscription. It used the real service worker, authenticated API and database.

1. Chrome registered one worker at `/sw.js` with scope `/`.
2. Driver registration succeeded. The notification control became available after registration.
3. The browser posted a subscription with `expirationTime: null` to `/api/v1/civilians/me/push-subscription` and received HTTP 200.
4. The stored-data view returned HTTP 200 and displayed **Push registered**.
5. With the server flag off, the public configuration withheld the VAPID public key even when test keys existed.

## Encrypted dispatch check

A separate local check registered a test driver with a generated browser key pair. The test read the encrypted value back from PostgreSQL and confirmed that decryption reproduced the original subscription. It then invoked the server's targeted delivery path for a driver without a writable socket.

The server generated one A1 request with an encrypted `aes128gcm` body and a VAPID authorization header. The test intercepted the request in memory before network transmission and returned a synthetic HTTP 201. A2, A3, CLEAR and an A1 after alert consent was withdrawn produced no further requests.

## Scope and reproduction

The server attempts Web Push only for a previously selected A1 recipient whose socket cannot queue the alert. It records the channel used. A queued message or provider acceptance alone cannot confirm device display. The check did not contact an external push provider or establish background delivery on a phone.

Use the [README verification steps](README.md#verification--testing) to repeat the checks and [driver notification instructions](README.md#driver-notifications) to configure an opt-in deployment. Keep real credentials outside version control. The [audit](AUDIT_REPORT.md) describes the issues corrected during verification.
