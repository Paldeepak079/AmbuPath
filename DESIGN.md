# AmbuPath — UI/UX & Design System

> **Status:** Draft v1.0 · **Related:** [PRD](PRD.md) · [ARCHITECTURE](ARCHITECTURE.md) · [API](API.md) · [SECURITY](SECURITY.md) · [TESTING](TESTING.md)

**Design direction:** *liquid glassmorphism* — translucent, depth-aware, softly refractive surfaces with fluid motion, in the spirit of modern smartphone "liquid glass" interfaces — layered over an **interactive 3D map**. This is an **independent implementation** (CSS/SVG/WebGL); it uses no third-party platform assets, icons or trademarks.

> **Non-negotiable safety rule:** aesthetics yield to legibility. The **driver alert surface** is high-contrast, large-type, voice-first and *not* decorative glass. Rich glass/3D is used for dashboards, portals, onboarding and non-driving contexts.

---

## 1. Design Principles

| # | Principle | Meaning in practice |
|---|---|---|
| 1 | **Calm urgency** | Early notice is *calm* (A1); only the final stages are assertive (A2/A3). Avoid alarm-style red flashing for civilians. |
| 2 | **Glanceable, hands-free** | Voice-first for drivers; ≤ 8 words visible; no interaction required while moving. |
| 3 | **Depth explains hierarchy** | Z-depth shows what matters: map (z0) → corridor (z1) → panels (z2) → sheets (z3) → alerts (z4). |
| 4 | **Honest data** | Every non-live element wears a **provenance badge** (§5.9). |
| 5 | **Fluid, purposeful motion** | Motion communicates state change (approach, passed, degraded) — never decoration. |
| 6 | **Privacy visible** | Civilians always see what is shared; authority views never show individuals. |
| 7 | **Graceful degradation** | Glass → frosted solid → opaque as capability/accessibility needs demand. |

---

## 2. Liquid Glass Visual Language

### 2.1 Anatomy of a glass surface
1. **Backdrop blur + saturation** (frosted content beneath, vivid colours preserved).
2. **Tint layer** (very low-opacity gradient — light or dark).
3. **Edge highlight** (1 px gradient rim, brighter at top-left — the "lit edge").
4. **Specular sheen** (soft radial highlight following pointer/tilt).
5. **Inner shadow & soft outer shadow** (thickness + lift).
6. **Optional refraction** (SVG displacement of the backdrop at edges — *Chromium-only enhancement*).

### 2.2 Core tokens (CSS custom properties)

```css
:root {
  /* glass */
  --glass-blur: 24px;
  --glass-saturate: 180%;
  --glass-tint-light: linear-gradient(135deg, rgba(255,255,255,.34), rgba(255,255,255,.10));
  --glass-tint-dark:  linear-gradient(135deg, rgba(30,34,48,.52),  rgba(18,20,30,.28));
  --glass-rim: linear-gradient(135deg, rgba(255,255,255,.75), rgba(255,255,255,.08) 40%, rgba(255,255,255,.35));
  --glass-shadow: 0 12px 40px rgba(8,12,28,.28), 0 2px 6px rgba(8,12,28,.18);
  --glass-inner: inset 0 1px 0 rgba(255,255,255,.55), inset 0 -1px 0 rgba(255,255,255,.08);
  --radius-sm: 14px; --radius-md: 22px; --radius-lg: 32px; --radius-pill: 999px;
  /* motion */
  --ease-liquid: cubic-bezier(.22,1.2,.36,1);   /* slight overshoot, "jelly" */
  --ease-out: cubic-bezier(.16,1,.3,1);
  --dur-xs: 120ms; --dur-sm: 220ms; --dur-md: 380ms; --dur-lg: 640ms;
}
```

### 2.3 Reference glass component (CSS)

```css
.glass {
  position: relative;
  background: var(--glass-tint-dark);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
          backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  border-radius: var(--radius-md);
  box-shadow: var(--glass-shadow), var(--glass-inner);
  isolation: isolate;
}
.glass::before {                 /* lit rim */
  content:""; position:absolute; inset:0; border-radius:inherit; padding:1px;
  background: var(--glass-rim);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor; mask-composite: exclude; pointer-events:none;
}
.glass::after {                  /* specular sheen following pointer/tilt */
  content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
  background: radial-gradient(180px circle at var(--mx,30%) var(--my,0%), rgba(255,255,255,.28), transparent 60%);
  mix-blend-mode: soft-light; opacity: var(--sheen,.9);
  transition: opacity var(--dur-sm) var(--ease-out);
}
```

**Refraction enhancement (optional, Chromium):**
```html
<svg width="0" height="0"><filter id="lens">
  <feTurbulence type="fractalNoise" baseFrequency=".012" numOctaves="2" result="n"/>
  <feDisplacementMap in="SourceGraphic" in2="n" scale="14" xChannelSelector="R" yChannelSelector="G"/>
</filter></svg>
<style>.glass--lens{ backdrop-filter: url(#lens) blur(18px) saturate(170%); }</style>
```
Feature-detect; fall back to plain blur on Safari/Firefox.

### 2.4 Fallback ladder
| Condition | Rendering |
|---|---|
| Full support | Glass + sheen (+ lens on Chromium) |
| `backdrop-filter` unsupported / low-power mode | Semi-opaque frosted gradient, no blur |
| `prefers-reduced-transparency` (where supported) / user toggle | Opaque tinted panels, same layout |
| `prefers-contrast: more` | Opaque high-contrast, strong borders |
| Driver alert surface (always) | Opaque, high contrast (§5.7) |

---

## 3. 3D Design System

### 3.1 Depth model
| Layer | z | Content | Treatment |
|---|---:|---|---|
| z0 | 0 | 3D basemap (MapLibre, pitch up to ~60°, extruded buildings) | Dimmed in dark theme to keep overlays readable |
| z1 | 1 | Corridor ribbons, route, A1 window, hot cells | Extruded translucent ribbons with animated flow |
| z2 | 2 | Glass panels (nav rail, inspector, stats) | Blur 24 px, subtle parallax |
| z3 | 3 | Sheets/modals (triage, hospital recommendations) | Blur 32 px, stronger shadow, spring-in |
| z4 | 4 | Alert overlays/toasts | Highest contrast; never blurred behind text |

### 3.2 3D elements
| Element | Technology | Notes |
|---|---|---|
| **Basemap** | MapLibre GL JS (vector tiles, `fill-extrusion` buildings) | Self-hosted tiles; pitch/bearing animation on follow |
| **Corridor ribbon (A2)** | `deck.gl` `PathLayer`/custom on MapLibre | Width = lane-agnostic ribbon; length = live `L`; colour = stage; pulsing flow along direction |
| **A1 window** | `deck.gl` `ScatterplotLayer`/arc segment | A "sliding gate" 200–300 m long at `s*`, labelled "≈ 5 min" |
| **Hot cells** | geohash-6 polygons, extruded low | Tier colours (WATCH/NEAR/IMMINENT); fade in/out |
| **Ambulance marker** | `three.js` custom layer, **original low-poly model** | Banking on turns, soft emissive pulse, glass halo ring |
| **Civilian dots** | instanced points (SIMULATED vs LIVE shaped differently) | Aggregated on the authority view (counts/heat only, no individual tracking of *real* users) |
| **Hero scenes** (landing/demo) | react-three-fiber | Glass orb pulse, orbiting route ribbons; static fallback image |
| **Parallax** | Pointer + `DeviceOrientation` (permission-gated) | ≤ 8 px translation; disabled under reduced motion |

### 3.3 Quality tiers
`ULTRA` (lens + 3D marker + extrusions) → `HIGH` (3D marker, extrusions) → `BALANCED` (2.5D, no lens) → `LITE` (2D map, flat glass). Auto-selected from frame-time sampling; user override in Settings. *Target: smooth interaction on mid-range hardware in BALANCED; unvalidated until Phase 8 profiling.*

---

## 4. Foundations

### 4.1 Colour (semantic)
| Token | Dark theme | Light theme | Use |
|---|---|---|---|
| `--bg-map` | `#0B1020` | `#E9EEF7` | Map scrim |
| `--ink-1` | `#F5F7FF` | `#0E1424` | Primary text |
| `--ink-2` | `#AEB8D6` | `#44506E` | Secondary text |
| `--accent` | `#4DA3FF` | `#0A6CFF` | Primary actions, route |
| `--stage-a1` | `#5BC8FF` (calm cyan) | `#0A8CC4` | Advance notice |
| `--stage-a2` | `#FFB020` (amber) | `#C97A00` | Corridor alert |
| `--stage-a3` | `#FF4D5E` (coral red) | `#D81F36` | Imminent |
| `--clear` | `#3DDC97` | `#0F9E65` | Cleared / OK |
| `--degraded` | `#B38CFF` | `#6B3FD6` | Degraded / SMS mode |
| `--prov-live` | `#3DDC97` | `#0F9E65` | Provenance LIVE |
| `--prov-sim` | `#FFC24D` | `#B07400` | Provenance SIMULATED |
| `--prov-stub` | `#B38CFF` | `#6B3FD6` | Provenance STUBBED |

Colour is **never the only signal** — always paired with icon + text/shape.

### 4.2 Typography
- UI: system UI stack (SF-like feel without bundling proprietary fonts): `ui-sans-serif, system-ui, "Inter", "Segoe UI", Roboto, sans-serif`.
- Numerals: tabular (`font-variant-numeric: tabular-nums`) for ETA/metrics.
- Scale (px): 12 / 14 / 16 / 20 / 28 / 40 / 64. **Driver alert headline ≥ 40 px.**
- Multi-script support: Devanagari and other regional scripts via system fonts / Noto fallbacks.

### 4.3 Spacing, radii, elevation
4-pt grid (4, 8, 12, 16, 24, 32). Radii per tokens above. Elevation = shadow + blur, not colour changes.

### 4.4 Iconography
Original line icons (2 px, rounded), outline → filled on active with a 220 ms morph. No brand marks.

---

## 5. Component Library

### 5.1 `GlassPanel`
Props: `elevation (1–3)`, `tone (light|dark)`, `interactive` (sheen follows pointer), `variant (glass|frosted|solid)`. Content never relies on blur for contrast.

### 5.2 `GlassButton`
States: rest → hover (sheen shift, +1 elevation) → press (scale 0.97, 120 ms, `--ease-liquid` release) → loading (rim traces clockwise) → success (rim fills green). Minimum target 44×44 px (touch), **64×64 px for ambulance terminal**.

### 5.3 `GlassSheet`
Bottom sheet with three detents (peek / half / full), spring physics, grabber, rubber-band overscroll. Used for triage and hospital recommendations.

### 5.4 `GlassTabBar` / `NavRail`
Floating pill with a **morphing selection lens** that slides between items (shared-layout animation, 380 ms).

### 5.5 `CorridorRibbon` (map)
- Geometry from live engine (`L`, route slice). Colour by regime: A2 amber, A3 coral.
- **Flow animation:** dashes advance along travel direction at a speed proportional to ambulance speed (visual only).
- **Breathing:** length eases to new `L` over 380 ms when parameters change (never jumps).
- A1 gate: ring segment labelled `≈ 5 min ± Ns` (N from [TRD §4.3](TRD.md)).

### 5.6 `AmbulanceMarker3D`
Original low-poly model; heading-aligned; emissive pulse rate tied to stage; **DEGRADED** state replaces solid pulse with a dashed halo and "SMS" glyph.

### 5.7 `DriverAlertOverlay` (civilian, safety-critical)
```
┌──────────────────────────────────────────┐   opaque, high contrast
│  ◀ KEEP LEFT                  (icon 64px) │   headline ≥ 40 px, 1–3 words
│  Ambulance behind you                    │   ≤ 8 words subtext
│  ●●●○  ~25 s        [ AUDIO ON ]          │   progress dots + time bucket
│  Follow traffic rules. Do not run signals │   fixed advisory line
└──────────────────────────────────────────┘
```
- Voice plays first; text is supportive. No buttons needed while moving. Auto-dismiss on CLEAR with 600 ms fade.
- A1 variant is a **calm** top banner (glass allowed, non-modal), not full-screen.
- Direction arrow rotates to indicate move direction (left-hand traffic default; configurable).

### 5.8 `MetricTile`, `Timeline`, `StageChips`
Animated number tweens (≤ 400 ms), sparkline fade-in; timeline scrubber for replay with glass playhead.

### 5.9 `ProvenanceBadge` (cross-cutting; required everywhere)
| Value | Glyph | Colour | Label | Where shown |
|---|---|---|---|---|
| `LIVE` | solid dot | `--prov-live` | **LIVE** | Real devices, real integrations |
| `SIMULATED` | hollow dot + wave | `--prov-sim` | **SIM** | Simulated civilians, traffic, hospital seed data |
| `STUBBED` | square-dash | `--prov-stub` | **STUB** | FCM/APNs, CAD, HIS, aggregator SMS |

Rules: appears on map markers (corner pip), list rows, panels with mixed data (split bar), charts (legend), exported reports (header). Tooltip explains the meaning. **A global "Data Sources" chip** in the header opens a popover generated from `GET /provenance`. Mixed dashboards display a **proportion bar** (e.g., 3 LIVE / 400 SIM civilians).

### 5.10 `DegradedBanner`
Violet glass ribbon with SMS glyph and live "last fix age" counter; slides in from top with `--ease-liquid`; persists until restored; accompanied by non-colour cue (dashed ambulance halo).

---

## 6. Motion System

| Pattern | Duration | Easing | Notes |
|---|---|---|---|
| Surface enter (panel) | 380 ms | `--ease-liquid` | Scale 0.96→1, blur 0→24 px, opacity 0→1 |
| Sheet detent change | spring (stiffness 260, damping 28) | physics | Velocity-aware |
| Selection lens move | 380 ms | `--ease-liquid` | Shared layout |
| Corridor length change | 380 ms | `--ease-out` | Interpolate `L` |
| Stage transition (A1→A2) | 220 ms | `--ease-out` | Colour crossfade cyan→amber + haptic tick |
| Alert enter (driver) | 180 ms | ease-out | **No bounce** (avoid distraction) |
| Clear | 600 ms | ease-in-out | Fade to green, then dismiss |
| Map follow | 800 ms | ease-out | Pitch/bearing smoothing |
| Degraded entry | 380 ms | `--ease-liquid` | Halo dashes in |

**Rules:** ≤ 2 simultaneous large animations; all motion honours `prefers-reduced-motion` (replace with fades ≤ 120 ms, disable parallax/flow); animations never block input; no autoplay audio except alerts.

---

## 7. Surfaces, Screens & Animated User Journeys

### 7.1 Surface map
| Surface | User | Form factor | Glass level |
|---|---|---|---|
| Ambulance Terminal | Crew | Mounted phone/tablet, landscape-friendly | Medium (large targets, high contrast) |
| Civilian App | Drivers | Phone | Light glass (onboarding/privacy); **opaque driver alerts** |
| Hospital Portal | ED staff | Desktop/tablet | Full glass |
| Authority Dashboard | Dispatcher/supervisor | Large display | Full glass + 3D map |
| Sim Control | Admin/demo | Desktop | Full glass |

### 7.2 Authority Dashboard layout

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ◉ AmbuPath   [Data Sources: 3 LIVE · 412 SIM · 4 STUB ▾]    Health ● L0   ⏱ 15:56 │  glass header
├────┬───────────────────────────────────────────────────────────┬─────────────────┤
│Nav │                                                           │ Inspector        │
│rail│              3D MAP  (pitch 55°)                          │ INC-…-0042       │
│    │        ═══►(A2 ribbon)  ◯══(A1 gate ≈5 min ±12 s)         │ ETA 03:12        │
│ ⌂  │   hot cells (WATCH/NEAR/IMMINENT)    ✚ hospitals (SIM)    │ Speed 38 km/h    │
│ 🚑 │                                                           │ L=278 m  Regime  │
│ ✚  │                                                           │ Urban flow       │
│ 🛡  │                                                           │ Alerts: A1 214   │
│ ▶  │                                                           │ A2 37  A3 6      │
├────┴───────────────────────────────────────────────────────────┴─────────────────┤
│ Timeline ▸────●──────────────────────────────  [⏮ ⏯ ⏭]  speed 1× 2× 5× 10×      │
└──────────────────────────────────────────────────────────────────────────────────┘
```
Civilian density is shown as **aggregate heat/counts**; no individual real devices are plotted.

### 7.3 Ambulance Terminal (landscape)

```
┌────────────────────────────────────────────────────────────────────────┐
│ 🚑 AMB-07   ● ONLINE (WS)          INC-…-0042  EN ROUTE SCENE   [LIVE] │
├───────────────────────────────────────────────┬────────────────────────┤
│                                               │ ETA  06:40             │
│        MAP + route + corridor ribbon          │ Next: Turn left 300 m  │
│                                               │ ───────────────────────│
│                                               │ [  TRIAGE  ] (64 px)   │
│                                               │ [ HOSPITALS ]          │
└───────────────────────────────────────────────┴────────────────────────┘
 Degraded: ▓▓ DEGRADED — SMS fallback active · last fix 18 s ▓▓ (violet ribbon)
```

### 7.4 Journey J1 — Civilian: calm notice → make way → cleared  *(animated storyboard)*

```mermaid
sequenceDiagram
  participant U as Civilian (driving)
  participant UI as Civilian App
  participant S as AmbuPath
  S->>UI: hotcells.update (WATCH)
  Note over UI: presence starts (invisible), privacy pip pulses once
  S->>UI: alert.a1 (≈5 min)
  Note over UI: Calm glass banner slides from top (380ms, liquid); soft chime; optional soft voice
  S->>UI: alert.a2 (inside corridor)
  Note over UI: Banner crossfades cyan→amber (220ms); full opaque overlay; VOICE: "Ambulance approaching from behind. Keep left and slow down."; haptic
  S->>UI: alert.a3 (≤100 m / ≤10 s)
  Note over UI: Arrow pulses; short voice; haptic double-tap
  S->>UI: alert.clear (passed)
  Note over UI: Overlay fades to green check (600ms) → dismiss; presence stops when leaving hot cells
```

| t (relative) | Visual | Audio/haptic |
|---|---|---|
| A1 (≈ T−5 min) | Glass banner drops in, 8 s auto-dim; ETA bucket chip "about 5 min" | Soft chime (optional soft voice) |
| A2 (≈ 18–36 s) | Opaque overlay, amber, big arrow ◀ | **Voice**, single haptic |
| A3 (≤ 10 s) | Arrow pulses ×2 (180 ms), red accent edge | Short voice, double haptic |
| CLEAR | Green check morph, fade 600 ms | Subtle tick |

### 7.5 Journey J2 — Ambulance: dispatch → activation → hospital → hand-over

1. **Assignment toast** (glass, springs from bottom) → "Accept" (64 px). 
2. **Activation sheet:** hold-to-activate button (rim fills over 700 ms — prevents accidental activation) → device signs challenge → success ripple; map pitch eases to 60°, corridor ribbon draws forward along route (draw-on animation 640 ms).
3. **Live drive:** ribbon "breathes" with `L`; connectivity chip shows ● ONLINE; speed regime label updates.
4. **Triage sheet (half detent):** large segmented controls; completes in a few taps; haptic confirm.
5. **Hospital sheet:** ranked cards slide in staggered (60 ms offset); each shows ETA, capability chips, reasons, freshness ("capacity 4 min ago"), **SIM** badge for seeded data; tap to confirm → card expands into destination header (shared-element transition).
6. **Hospital ack:** pill morphs from "Waiting…" to "Accepted ✓" (or shows "Declined — rerouting" with re-rank animation).
7. **Arrival:** ribbon retracts, halo collapses, summary sheet.

### 7.6 Journey J3 — Connectivity loss (degraded mode)
```mermaid
stateDiagram-v2
  [*] --> Online
  Online --> Degraded: WS silent > 10 s
  Degraded --> Online: WS restored
  note right of Degraded: Violet ribbon slides in (380ms) • ambulance halo turns dashed • A2 ribbon fades to outline • counter "last fix 18 s" • SMS glyph pulses on each frame sent
```
Dashboard mirrors: ambulance marker dashed; A2 ribbon becomes outline with caption "A2 suspended — A1 window widened"; widened A1 gate animates wider (480 ms).

### 7.7 Journey J4 — Hospital pre-alert
Incoming card drops into list with a glass "ripple"; shows triage chips (IMMEDIATE ◉, STROKE), live ETA countdown (ticks every second, tabular numerals), needs (STROKE_TEAM). **Accept/Divert** are 48 px; divert opens a sheet with reason chips. Freshness nudge if resource counts > 15 min old.

### 7.8 Journey J5 — Civilian onboarding & privacy
1. Hero 3D orb pulses (static fallback if reduced motion).  
2. Three consent cards (Alerts · Location *only near an ambulance route* · Voice) with live **privacy preview**: a mini-map showing "nothing is sent here" (no ambulance nearby) → animated demo toggling to "location shared for seconds".  
3. **Privacy Centre** (persistent): "What we hold" panel, Pause, Erase (hold to confirm).

### 7.9 Journey J6 — Authority simulation demo
Scenario picker (glass carousel) → run controls (pause/1×/2×/5×/10×) → **fault injection tray** (Link down · GPS noise · Fake ambulance · Replay) → results panel with **"Model-conditional" watermark** and provenance split bars.

### 7.10 Voice & Language
Voice templates keyed by `msg_key` ([API §5](API.md)); calm, short, neutral tone; locale packs; voice rate/volume follow system; speech always duckable (audio focus) in production. Prototype uses `speechSynthesis` (foreground).

---

## 8. Accessibility & Driver Safety (WCAG 2.2 AA for non-driving UIs)

| Area | Requirement |
|---|---|
| Contrast | Text ≥ 4.5:1 (large ≥ 3:1) **against the actual rendered background**; glass panels use a minimum opaque scrim under text. Driver overlay targets ≥ 7:1. |
| Not colour-only | Stage conveyed by icon + text + shape, not hue alone (colour-blind safe palette check). |
| Motion | `prefers-reduced-motion` → fades only; no parallax; no flow animation. |
| Transparency | `prefers-reduced-transparency` / in-app "Solid surfaces" toggle. |
| Targets | ≥ 44 px; ambulance terminal ≥ 64 px; activation is hold-to-confirm. |
| Screen readers | ARIA live regions: A1 `polite`, A2/A3 `assertive`; focus never stolen from navigation while driving. |
| Audio | Voice alert is the primary channel; captions always shown; volume independent of media where platform allows. |
| Cognitive load | ≤ 8 words visible during A2/A3; one instruction at a time; consistent icon language. |
| Hands-free | No required taps while vehicle moving (Drive Mode). |
| Photosensitivity | No flashing > 3 Hz; pulses are slow, low-contrast-delta. |
| i18n/RTL | Logical CSS properties; RTL mirrors layout; arrows follow *road direction setting*, not UI direction. |
| Hearing | Haptics + visual banner as parallel channels. |

> Legibility, safety and accessibility **override** visual flourish. Any design change touching §5.7 needs a safety review.

---

## 9. Implementation Notes

- **Stack:** React + Vite; CSS variables for tokens; Framer Motion for layout/spring; MapLibre + deck.gl; react-three-fiber for hero/3D marker; Zustand for UI state.
- **Perf:** use `will-change` sparingly; avoid stacking > 3 backdrop-filter layers in one viewport; prefer `transform/opacity`; throttle sheen updates to `requestAnimationFrame`; limit blur radius on `LITE`.
- **Theming:** `data-theme="dark|light"` + system preference; map style swaps with theme.
- **Asset policy:** all 3D models, icons and illustrations are original or properly licensed; no copyrighted vehicle models or emergency-service marks.
- **Storybook-style catalogue** (`apps/web/design`) for glass components with provenance and fallback toggles to review states.

---

## 10. Design QA Checklist

- [ ] Driver alert opaque, ≥ 7:1 contrast, ≤ 8 words, voice works with screen locked-in-foreground  
- [ ] Reduced-motion / reduced-transparency / high-contrast variants verified  
- [ ] Provenance badge on every mixed-data view and export  
- [ ] Degraded state has non-colour cues  
- [ ] Hold-to-activate cannot be triggered accidentally  
- [ ] A2 ribbon length animates smoothly with `L` changes; no jumps  
- [ ] Glass fallbacks verified on Safari, Firefox, Chromium, low-power devices  
- [ ] No individual civilian position visible anywhere in authority/hospital UIs
