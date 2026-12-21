# AmbuPath Phase 2 summary

**Verified locally on 21 December 2026.** The production build, TypeScript, lint, 79 unit tests, the integration suite and all 10 Playwright tests passed.

- **Driver notifications.** A registered driver can store and refresh an encrypted subscription. A1 falls back to Web Push only when a targeted WebSocket send cannot be queued, the server flag is enabled, VAPID is configured and the driver has consented. The default remains off.
- **Simulation.** S-1 through S-4 passed for opposite heading, a parallel street, a driver outside the corridor and a stale GPS fix. All 33 benchmark and sweep runs recorded zero duplicate and zero invalid alerts.
- **Delivery limits.** Chrome confirmed the authenticated POST and stored subscription. A separate test intercepted one encrypted A1 request before network transmission. The later [Phase 3 check](reports/phase-3-phone-demo.md) confirmed visible Web Push on one Android phone. The car display is still on the roadmap.

See the [verification report](FINAL_REPORT.md) for evidence, [implementation status](IMPLEMENTATION_STATUS.md) for feature boundaries and [audit](AUDIT_REPORT.md) for the corrections.
