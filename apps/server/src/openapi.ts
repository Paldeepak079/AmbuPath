export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "AmbuPath Emergency Response Coordination API",
    version: "1.0.0",
    description:
      "REST, WebSocket (/ws/v1), and HMAC-authenticated SMS webhook surface for AmbuPath.",
  },
  servers: [{ url: "/" }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      webhookHmac: {
        type: "apiKey",
        in: "header",
        name: "X-AmbuPath-Signature",
        description:
          "HMAC-SHA256 hex digest over `${X-AmbuPath-Timestamp}.${JSON body}`",
      },
    },
  },
  paths: {
    "/api/v1/health": { get: { summary: "Liveness probe" } },
    "/api/v1/ready": {
      get: { summary: "Readiness probe (Postgres, Redis, OSRM)" },
    },
    "/api/v1/config/public": {
      get: { summary: "Non-secret runtime config & VAPID public key" },
    },
    "/api/v1/provenance": {
      get: {
        summary: "Dynamic subsystem status (LIVE / SIMULATED / STUBBED)",
      },
    },
    "/api/v1/openapi.json": {
      get: { summary: "OpenAPI 3.1 specification" },
    },
    "/api/v1/alert-keys": {
      get: { summary: "Root-signed JWKS of active ES256 alert-signing keys" },
    },
    "/api/v1/root-key": {
      get: { summary: "Pinned root verification public JWK" },
    },
    "/api/v1/metrics": {
      get: {
        summary: "Prometheus metrics (ADMIN / AUDITOR / AUTHORITY_SUPERVISOR)",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/auth/staff/login": {
      post: { summary: "Staff email + password + TOTP login" },
    },
    "/api/v1/auth/refresh": {
      post: {
        summary: "Rotate access + refresh token (with reuse detection)",
      },
    },
    "/api/v1/auth/logout": {
      post: { summary: "End active session", security: [{ bearerAuth: [] }] },
    },
    "/api/v1/auth/device/challenge": {
      post: {
        summary: "Issue single-use nonce for enrolled ambulance terminal",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/auth/device/token": {
      post: {
        summary: "Exchange signed challenge for cnf.jkt device-bound JWT",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/devices": {
      get: {
        summary: "List enrolled ambulance terminals",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/devices/enroll": {
      post: {
        summary: "Submit ambulance terminal ES256 public key",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/devices/{id}/rotate-key": {
      post: {
        summary: "Rotate terminal ES256 key (ADMIN)",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/devices/{id}/{action}": {
      post: {
        summary: "Approve, suspend, or revoke terminal (ADMIN)",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/incidents": {
      get: {
        summary: "Role-scoped active & recent incidents",
        security: [{ bearerAuth: [] }],
      },
      post: {
        summary: "Create & assign incident (DISPATCHER)",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/incidents/{id}": {
      get: { summary: "Incident detail", security: [{ bearerAuth: [] }] },
    },
    "/api/v1/incidents/{id}/activate": {
      post: {
        summary: "Submit signed emergency leg activation request",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/incidents/{id}/approve": {
      post: {
        summary: "Dispatcher approves signed activation request",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/incidents/{id}/deny": {
      post: {
        summary: "Dispatcher denies activation request",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/incidents/{id}/triage": {
      put: {
        summary: "Save triage (optional encrypted note) & rank hospitals",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/incidents/{id}/hospital-recommendations": {
      get: {
        summary: "Ranked hospital recommendations with explanations",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/incidents/{id}/destination": {
      post: {
        summary: "Confirm destination hospital & issue pre-alert",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/sim/alert-ahead": {
      post: {
        summary: "Preview or test seven synthetic drivers on Sansad Marg (ADMIN / SIM_OPERATOR only)",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", additionalProperties: false,
                  required: ["action", "inactive"],
                  oneOf: [{ required: ["elapsedMs"] }, { required: ["position"] }],
                properties: {
                  action: { type: "string", enum: ["preview", "alert"] },
                    elapsedMs: { type: "integer", minimum: 0, maximum: 40000, description: "Simulation clock at the instant the operator pressed the alert button" },
                    position: { type: "string", enum: ["approach", "past"], description: "Legacy start and end bookmarks" },
                    alreadyAlerted: { type: "array", maxItems: 7, uniqueItems: true, items: { type: "string", enum: ["A","B","C","D","E","F","G"] } },
                  inactive: { type: "array", maxItems: 7, items: { type: "string", enum: ["A","B","C","D","E","F","G"] } },
                },
              },
            },
          },
        },
        responses: {
            "200": { description: "SIMULATED frame with four OSRM paths, elapsedMs, durationMs, s, extent, driver points and headings, alert or exclusion reason per vehicle and received count. No device delivery." },
          "400": { description: "Invalid simulation settings" },
          "403": { description: "Simulation disabled or unauthorized role" },
          "409": { description: "Emergency alerts stopped" },
        },
      },
    },
    "/api/v1/incidents/{id}/alert-ahead": {
      post: {
        summary:
          "Notify connected GPS drivers ahead on the approved leg from its active crew terminal",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["leg"],
                properties: { leg: { type: "string", format: "uuid" } },
              },
            },
          },
        },
        responses: {
          "200": {
            description:
              "Unique driver display receipts within two seconds and deliveries still unconfirmed",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["notified", "unconfirmed"],
                  properties: {
                    notified: { type: "integer", minimum: 0 },
                    unconfirmed: { type: "integer", minimum: 0 },
                  },
                },
              },
            },
          },
          "403": { description: "Wrong role, unit or terminal" },
          "409": { description: "Inactive leg or unreliable forward GPS" },
        },
      },
    },
    "/api/v1/incidents/{id}/corridor": {
      get: {
        summary: "Corridor geometry & state (no civilian identities)",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/incidents/{id}/arrive": {
      post: { summary: "Mark arrival at scene or hospital", security: [{ bearerAuth: [] }] },
    },
    "/api/v1/incidents/{id}/close": {
      post: { summary: "Complete handover & close incident", security: [{ bearerAuth: [] }] },
    },
    "/api/v1/incidents/{id}/cancel": {
      post: { summary: "Cancel incident & clear alerts", security: [{ bearerAuth: [] }] },
    },
    "/api/v1/hospital-notifications/{id}/ack": {
      post: {
        summary: "Accept or decline pre-alert (notification ID or incident ID)",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/hospitals": {
      get: { summary: "Hospital catalog", security: [{ bearerAuth: [] }] },
    },
    "/api/v1/hospitals/{id}/resources": {
      put: {
        summary: "Update hospital bed/ICU/vent/NICU/OT availability",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/hospitals/{id}/diversion": {
      put: {
        summary: "Update global or per-complaint diversion flags",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/civilians/register": {
      post: { summary: "Anonymous civilian driver registration & consent" },
    },
    "/api/v1/civilians/me/consent": {
      put: {
        summary: "Update/withdraw consent scopes (purges presence, keeps WS open)",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/civilians/me/push-subscription": {
      post: {
        summary: "Store envelope-encrypted Web Push subscription",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/civilians/me/data": {
      get: {
        summary: "Inspect stored device metadata & consent",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/civilians/me": {
      delete: {
        summary: "Full erasure (DB row, Redis presence & session)",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/audit": {
      get: {
        summary: "Recent hash-chained audit entries",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/audit/verify": {
      get: {
        summary: "Recompute & verify full audit hash chain",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/anomalies": {
      get: {
        summary: "Recent security & degradation anomalies",
        security: [{ bearerAuth: [] }],
      },
    },
    "/api/v1/config/corridor": {
      get: { summary: "Get versioned corridor parameters", security: [{ bearerAuth: [] }] },
      put: { summary: "Update corridor parameters (ADMIN)", security: [{ bearerAuth: [] }] },
    },
    "/api/v1/keys/rotate": {
      post: { summary: "Rotate active ES256 alert-signing key (ADMIN)", security: [{ bearerAuth: [] }] },
    },
    "/api/v1/alerts/stop": {
      post: { summary: "Global emergency kill switch", security: [{ bearerAuth: [] }] },
    },
    "/webhooks/sms/inbound": {
      post: {
        summary: "Inbound AP1 signed SMS frame or hospital ACK/DECL reply",
        security: [{ webhookHmac: [] }],
      },
    },
    "/webhooks/sms/status": {
      post: {
        summary: "Inbound SMS delivery receipt status update",
        security: [{ webhookHmac: [] }],
      },
    },
  },
};
