import { useEffect, useLayoutEffect, useRef, useState } from "react";
import maplibre, { type GeoJSONSource, type Map as GLMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  Box,
  LocateFixed,
  Minus,
  Plus,
  Layers3,
  Navigation,
  MapPin,
  Check,
} from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  bbox,
  hotCellsForRoutes,
  length,
  position,
  slice,
} from "../../../packages/core/src/geo.ts";
import type {
  Route,
  Point,
  Trip,
  Hospital,
} from "../../../packages/protocol/src/index.ts";
import { running } from "../../../packages/protocol/src/index.ts";
import { km } from "./client";
import {
  flatProjection,
  mapPoints,
  trialTime,
  TrialMarkers,
  type TrialOverlay,
} from "./TrialMarkers";
const places: [string, number, number][] = [
  ["CONNAUGHT PLACE", 77.2134, 28.6329],
  ["India Gate", 77.2295, 28.6127],
  ["Parliament", 77.207, 28.617],
  ["LODI COLONY", 77.2217, 28.5841],
  ["Khan Market", 77.2274, 28.6005],
  ["Pragati Maidan", 77.2444, 28.6188],
  ["JOR BAGH", 77.2109, 28.59],
  ["New Delhi", 77.206, 28.6062],
  ["Safdarjung", 77.1965, 28.5728],
  ["Jangpura", 77.2422, 28.5823],
  ["Chanakyapuri", 77.1872, 28.594],
  ["DARYAGANJ", 77.2407, 28.646],
  ["Paharganj", 77.2082, 28.646],
  ["Karol Bagh", 77.187, 28.651],
  ["PANDARA PARK", 77.2355, 28.6029],
  ["Defence Colony", 77.2314, 28.5706],
  ["AIIMS", 77.209, 28.565],
  ["Rajinder Nagar", 77.185, 28.632],
];
const colors = (light: boolean) =>
  light
    ? [
        "#e9edf5",
        "#c3e4d7",
        "#98c7ef",
        "#d6ddea",
        "#fff",
        "#a6b3c7",
        "#9caabe",
        "#8a9db9",
      ]
    : [
        "#101c32",
        "#122f34",
        "#102a4d",
        "#1f304c",
        "#263b5a",
        "#3a5270",
        "#506587",
        "#304562",
      ];
const data = (features: any[] = []) => ({
  type: "FeatureCollection" as const,
  features,
});
const feature = (coordinates: any, type = "LineString") => ({
  type: "Feature",
  properties: {},
  geometry: { type, coordinates },
});
function initMap(el: HTMLDivElement, light: boolean) {
  const c = colors(light);
  return new maplibre.Map({
    container: el,
    attributionControl: false,
    center: [77.22, 28.606],
    zoom: 12.5,
    minZoom: 10.6,
    maxZoom: 18.8,
    maxPitch: 62,
    maxBounds: [
      [77.11, 28.505],
      [77.32, 28.714],
    ],
    pitch: 37,
    bearing: -17,
    canvasContextAttributes: { antialias: true },
    style: {
      version: 8,
      sources: {
        city: {
          type: "geojson",
          data: location.origin + "/map.geojson",
          maxzoom: 16,
          buffer: 40,
        },
      },
      layers: [
        { id: "base", type: "background", paint: { "background-color": c[0] } },
        ...["park", "water"].map((k, i) => ({
          id: k,
          source: "city",
          type: "fill",
          filter: ["==", "k", k],
          paint: { "fill-color": c[i + 1] },
        })),
        {
          id: "river",
          source: "city",
          type: "line",
          filter: ["==", "k", "river"],
          paint: { "line-width": 16, "line-color": c[2] },
        },
        {
          id: "rail",
          source: "city",
          type: "line",
          filter: ["==", "k", "rail"],
          paint: {
            "line-width": 1,
            "line-color": c[6],
            "line-dasharray": [2, 4],
          },
        },
        {
          id: "building",
          source: "city",
          type: "fill-extrusion",
          filter: ["==", "k", "building"],
          minzoom: 12,
          paint: {
            "fill-extrusion-color": c[3],
            "fill-extrusion-height": ["get", "h"],
            "fill-extrusion-opacity": 0.85,
          },
        },
        ...[0, 1, 2, 3].map((i) => ({
          id: "road" + i,
          source: "city",
          type: "line",
          filter: ["all", ["==", "k", "road"], ["==", "r", i]],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": c[[4, 5, 5, 6][i]],
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              11,
              [0.5, 0.8, 1.1, 1.6][i],
              14,
              [1, 1.6, 2.3, 3][i],
              18,
              6 + i * 4,
            ],
          },
        })),
      ],
    } as any,
  });
}
type Props = {
  route: Route;
  trip?: Trip;
  trial?: TrialOverlay;
  hospitals: Hospital[];
  light: boolean;
  unit?: string;
  selectHospital?: (h: Hospital) => void;
};
const van =
  '<svg viewBox="0 0 44 44" width="36" height="36"><path fill="#fff" d="M4 11h22v8h7l7 8v8H4z"/><path fill="#254d9d" d="M28 21h4l5 6h-9z"/><path fill="#ff5d74" d="M13 14h4v4h4v4h-4v4h-4v-4H9v-4h4z"/><path stroke="#64eaff" stroke-width="3" d="M9 8h10"/><g fill="#142653" stroke="#c1d9ff" stroke-width="2"><circle cx="12" cy="35" r="4"/><circle cx="33" cy="35" r="4"/></g></svg>';
export function CityMap({
  route,
  trip: t,
  trial,
  hospitals,
  light,
  unit,
  selectHospital,
}: Props) {
  const host = useRef<HTMLDivElement>(null),
    map = useRef<GLMap | null>(null),
    [ready, setReady] = useState(0),
    [fallback, setFallback] = useState(false);
  const [layers, show] = useState(false),
    [cells, setCells] = useState(false),
    [hosp, setHosp] = useState(true),
    [pitch, setPitch] = useState(trial ? 0 : 37),
    [tracking, follow] = useState(false);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const hospitalsRef = useRef<Hospital[]>(hospitals);
  hospitalsRef.current = hospitals;
  const selectHospitalRef = useRef(selectHospital);
  selectHospitalRef.current = selectHospital;
  const second = useRef<maplibre.Marker | null>(null);
  const lastCorridor = useRef<{ map: GLMap; s: number; extent: number } | null>(null);
  const mref = useRef<maplibre.Marker | null>(null),
    s = trial?.frame.s ?? t?.s ?? 0,
    end = length(route),
    active = t && running(t.phase);
  const routeKey = [route.points[0], route.points.at(-1), end].join("-");
  const fit = (m: GLMap, instant = false) => {
    const b = mapPoints(route, trial?.frame).reduce(
      (b, p) => b.extend(p),
      new maplibre.LngLatBounds(route.points[0], route.points[0]),
    );
    const y = Math.max(28, Math.min(90, m.getContainer().clientHeight * 0.19)),
      x = Math.max(28, Math.min(90, m.getContainer().clientWidth * 0.16));
    const portrait = m.getContainer().clientWidth < 520;
    m.fitBounds(b, {
      padding: trial
        ? { top: 60, bottom: 64, left: 36, right: 66 }
        : { top: y, bottom: y, left: x, right: x },
      maxZoom: trial ? 18.6 : 15.2,
      pitch,
      bearing: trial && portrait ? 0 : -17,
      duration: instant || reduced ? 0 : 650,
    });
  };
  useEffect(() => {
    if (!host.current) return;
    let m: GLMap;
    try {
      m = initMap(host.current, light);
    } catch {
      setFallback(true);
      return;
    }
    map.current = m;
    const observer = new ResizeObserver(() => {
      m.resize();
      if (trial && m.getSource("planned")) fit(m, true);
    });
    observer.observe(host.current);
    m.on("dragstart", () => follow(false));
    m.on("load", () => {
      m.addSource("hot", { type: "geojson", data: data() });
      m.addLayer({
        id: "hot",
        source: "hot",
        type: "fill",
        paint: {
          "fill-color": "#4ce4d0",
          "fill-opacity": 0.11,
          "fill-outline-color": "#74f7db",
        },
      });
      for (const id of ["planned", "done", "near", "advance"])
        m.addSource(id, { type: "geojson", data: data() });
      m.addSource("hospitals", {
        type: "geojson",
        data: data(),
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 36,
      });
      m.addLayer({
        id: "hospitals-cluster",
        source: "hospitals",
        type: "circle",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": light ? "#1f54ba" : "#3a78ff",
          "circle-radius": ["step", ["get", "point_count"], 12, 10, 15, 30, 19],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
          "circle-opacity": 0.9,
        },
      });
      m.addLayer({
        id: "hospitals-point",
        source: "hospitals",
        type: "circle",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": [
            "case",
            ["==", ["get", "divert"], true],
            "#d81f36",
            [">", ["get", "updated"], 0],
            "#0f9e65",
            "#5a7396",
          ],
          "circle-radius": 7,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
        },
      });
      m.on("click", "hospitals-cluster", (e) => {
        const feat = e.features?.[0];
        if (!feat) return;
        const clusterId = feat.properties?.cluster_id;
        const src = m.getSource("hospitals") as GeoJSONSource;
        void src
          .getClusterExpansionZoom(clusterId)
          .then((zoom) =>
            m.easeTo({
              center: (
                feat.geometry as {
                  type: "Point";
                  coordinates: [number, number];
                }
              ).coordinates,
              zoom,
            }),
          )
          .catch(() => {});
      });
      m.on("click", "hospitals-point", (e) => {
        const id = e.features?.[0]?.properties?.id;
        const h = hospitalsRef.current.find((x) => x.id === id);
        if (!h) return;
        if (selectHospitalRef.current) selectHospitalRef.current(h);
        else
          new maplibre.Popup({ offset: 12 })
            .setLngLat(h.point)
            .setText(
              `${h.name} · ${h.updated > 0 ? h.available + " ED bays" : "Capacity unverified"} · ${h.provenance}`,
            )
            .addTo(m);
      });
      for (const lyr of ["hospitals-cluster", "hospitals-point"]) {
        m.on("mouseenter", lyr, () => {
          m.getCanvas().style.cursor = "pointer";
        });
        m.on("mouseleave", lyr, () => {
          m.getCanvas().style.cursor = "";
        });
      }
      for (const [id, source, w, color, opacity] of [
        ["glow", "planned", 16, "#3676ff", 0.23],
        ["case", "planned", 8, light ? "#ffffff" : "#142454", 0.95],
        ["path", "planned", 5, light ? "#305ef7" : "#5899ff", 1],
        ["done", "done", 5, light ? "#b3bed0" : "#486783", 1],
        ["advance", "advance", 8, "#4ceee1", 1],
        ["near", "near", 10, "#ffb542", 1],
      ] as const)
        m.addLayer({
          id,
          source,
          type: "line",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-width": w,
            "line-color": color,
            "line-opacity": opacity,
          },
        });
      for (const [name, x, y] of places) {
        if (
          name === "PANDARA PARK" ||
          name === "Pragati Maidan" ||
          name === "Defence Colony" ||
          (m.getContainer().clientWidth < 500 &&
            ![
              "New Delhi",
              "India Gate",
              "LODI COLONY",
              "Safdarjung",
              "Karol Bagh",
            ].includes(name))
        )
          continue;
        const el = document.createElement("span");
        el.className =
          "place" + (name === name.toUpperCase() ? " district" : "");
        el.innerText = name;
        new maplibre.Marker({ element: el }).setLngLat([x, y]).addTo(m);
      }
      setReady((n) => n + 1);
    });
    return () => {
      observer.disconnect();
      m.remove();
      map.current = null;
      setReady(0);
    };
  }, [light]);
  useEffect(() => {
    const m = map.current;
    if (!m || !ready || !m.getSource("planned")) return;
    fit(m, true);
    follow(false);
    const el = document.createElement("div");
    el.className = "van";
    el.innerHTML = van;
    el.title = unit || "Active unit";
    const marker = new maplibre.Marker({ element: el })
      .setLngLat(position(route, s))
      .addTo(m);
    mref.current = marker;
    if (t?.convoy) {
      const van2 = el.cloneNode(true) as HTMLElement;
      van2.classList.add("second");
      second.current = new maplibre.Marker({ element: van2 })
        .setLngLat(position(route, t.convoy.s))
        .addTo(m);
    }
    const pin = document.createElement("div");
    pin.className = "pin";
    pin.innerHTML = renderToStaticMarkup(
      <MapPin fill="currentColor" strokeWidth={1.5} size={32} />,
    );
    pin.title = "Route destination";
    const goal = trial
      ? undefined
      : new maplibre.Marker({ element: pin, anchor: "bottom" })
          .setLngLat(route.points.at(-1)!)
          .addTo(m);
    (m.getSource("planned") as GeoJSONSource).setData(
      data([feature(route.points)]),
    );
    return () => {
      marker.remove();
      goal?.remove();
      second.current?.remove();
      second.current = null;
    };
  }, [ready, routeKey, t?.id]);
  useEffect(() => {
    const m = map.current;
    if (!ready || !m || !m.getSource("hospitals")) return;
    const src = m.getSource("hospitals") as GeoJSONSource;
    src.setData(
      data(
        hosp
          ? hospitals.map((h) => ({
              type: "Feature",
              properties: {
                id: h.id,
                divert: h.divert,
                updated: h.updated,
              },
              geometry: { type: "Point", coordinates: h.point },
            }))
          : [],
      ),
    );
  }, [ready, hosp, hospitals]);
  useEffect(() => {
    const m = map.current;
    if (!m || !ready || !m.getSource("done")) return;
    const set = (id: string, f: any[]) =>
      (m.getSource(id) as GeoJSONSource).setData(data(f));
    const p = position(route, s);
    if (t?.convoy) second.current?.setLngLat(position(route, t.convoy.s));
    mref.current?.setLngLat(p);
    mref.current?.getElement().classList.toggle("warn", !!t?.degraded);
    const extent = trial?.frame.extent ?? (active && !t.degraded ? t.L : 0);
    // Keep the marker smooth while avoiding worker updates for sub-metre changes.
    if (trial) {
      const last=lastCorridor.current;
      if (last?.map===m && last.extent===extent && Math.abs(last.s-s)<1) return;
      lastCorridor.current={map:m,s,extent};
    }
    set("done", s ? [feature(slice(route, 0, s))] : []);
    set(
      "near",
      extent ? [feature(slice(route, s, Math.min(end, s + extent)))] : [],
    );
    if (trial) return;
    const width = t?.degraded ? 500 : t?.L || 0;
    set(
      "advance",
      active && t.gate
        ? [feature(slice(route, t.gate - width / 2, t.gate + width / 2))]
        : [],
    );
    set(
      "hot",
      cells && active
        ? Object.keys(
            hotCellsForRoutes(
              t.options.length ? t.options : [route],
              t.posteriors.length ? t.posteriors : [1],
              s,
              s + 420 * Math.max(1, t.v),
              t.v,
            ),
          ).map((h) => feature([bbox(h)], "Polygon"))
        : [],
    );
    if (tracking)
      m.easeTo({
        center: p,
        zoom: 15.5,
        pitch,
        bearing: m.getBearing(),
        duration: reduced ? 0 : 700,
      });
  }, [
    ready,
    routeKey,
    s,
    t?.degraded,
    cells,
    tracking,
    pitch,
    active,
    trial?.frame.extent,
  ]);
  return (
    <div className="map-wrap" data-testid="city-map">
      {fallback ? (
        <FlatMap route={route} s={s} light={light} trial={trial} />
      ) : (
        <div className="map-host" ref={host} />
      )}
      {!fallback && !!ready && map.current && trial && (
        <TrialMarkers overlay={trial} map={map.current} />
      )}
      <div className="map-chip glass">
        {trial ? (
          <>
            <span className="dot" /> Simulation · Sansad Marg
          </>
        ) : (
          <>
            <span className="dot good" />
            New Delhi <span className="muted">•</span> IN
          </>
        )}
      </div>
      {!fallback && (
        <div className="map-ctrl">
          {!trial && (
            <button
              title="Map layers"
              aria-label="Map layers"
              onClick={() => show(!layers)}
            >
              <Layers3 />
            </button>
          )}
          <button
            title="Toggle 3D"
            className={pitch ? "chosen" : ""}
            onClick={() => {
              const value = pitch ? 0 : 53;
              setPitch(value);
              map.current?.easeTo({
                pitch: value,
                duration: reduced ? 0 : 650,
              });
            }}
          >
            <Box />
            <small>{pitch ? "3D" : "2D"}</small>
          </button>
          <button aria-label="Zoom in" onClick={() => map.current?.zoomIn()}>
            <Plus />
          </button>
          <button aria-label="Zoom out" onClick={() => map.current?.zoomOut()}>
            <Minus />
          </button>
          {!trial && (
            <button
              aria-label="Follow vehicle"
              className={tracking ? "chosen" : ""}
              onClick={() => {
                follow(!tracking);
                if (tracking && map.current) fit(map.current);
              }}
            >
              <LocateFixed />
            </button>
          )}
          <button
            aria-label="Fit route"
            onClick={() => {
              follow(false);
              if (map.current) fit(map.current);
            }}
          >
            <Navigation />
          </button>
        </div>
      )}
      {layers && (
        <div className="layer-options glass">
          <button onClick={() => setHosp(!hosp)}>
            {hosp && <Check />}Hospitals
          </button>
          <button onClick={() => setCells(!cells)}>
            {cells && <Check />}Hot cells {active ? "" : "· during travel"}
          </button>
        </div>
      )}
      <div className="map-key glass">
        {trial ? (
          <>
            <i className="a2" />
            {Math.round(Math.min(end - s, trial.frame.extent))} m corridor
            {trial.frame.tested ? (
              <>
                <span className="trial-positive">
                  ✓ {trial.frame.received} received
                </span>
                <span>at {trialTime(trial.frame.elapsedMs)}</span>
              </>
            ) : (
              <span>· Tap a vehicle</span>
            )}
          </>
        ) : (
          <>
            <i />
            {km(end - s)} {t ? "left" : "route"}
          </>
        )}
        {active && (
          <>
            <i className="a1" />
            Advance
            <i className="a2" />
            Corridor
          </>
        )}
      </div>
      <a
        className="copyright"
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
      >
        © OpenStreetMap contributors
      </a>
    </div>
  );
}
function FlatMap({
  route,
  s,
  light,
  trial,
}: {
  route: Route;
  s: number;
  light: boolean;
  trial?: TrialOverlay;
}) {
  const ref = useRef<HTMLCanvasElement>(null),
    [features, set] = useState<any[]>([]),
    [zoom, z] = useState(1);
  const paint=useRef<(s:number)=>void>(()=>{});
  const current = useRef(s);
  useLayoutEffect(()=>{
    current.current=s;
    paint.current(s);
  },[s]);
  useEffect(() => {
    fetch("/map.geojson")
      .then((r) => r.json())
      .then((d) => set(d.features))
      .catch(() => set([]));
  }, []);
  useEffect(() => {
    const c = ref.current!,
      ctx = c.getContext("2d")!,
      palette = colors(light);
    // Cache the city once per camera or theme change. Only the route and
    // ambulance need to be redrawn on each frame.
    const background=document.createElement("canvas");
    function draw() {
      c.width = c.clientWidth * 1.4;
      c.height = c.clientHeight * 1.4;
      const W = c.width,
        H = c.height;
      const pt = flatProjection(route, W, H, zoom,trial?.frame);
      const line = (
        points: Point[],
        color: string,
        width: number,
        fill = false,
      ) => {
        ctx.beginPath();
        for (const p of points) ctx.lineTo(...pt(p));
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        if (fill) {
          ctx.fillStyle = color;
          ctx.fill();
        } else ctx.stroke();
      };
      ctx.fillStyle = palette[0];
      ctx.fillRect(0, 0, W, H);
      for (const f of features) {
        const a = f.properties,
          g = f.geometry;
        if (a.k === "road")
          line(g.coordinates, palette[4 + Math.min(a.r, 2)], a.r * 0.72 + 0.7);
        if (a.k === "park" || a.k === "water")
          line(g.coordinates[0], palette[a.k === "park" ? 1 : 2], 1, true);
      }
      ctx.fillStyle = light ? "#43577a" : "#9bb8df";
      ctx.font = "16px system-ui";
      for (const [n, x, y] of places) ctx.fillText(n, ...pt([x, y]));
      line(route.points, "#508aff", 7);
      background.width=W;
      background.height=H;
      background.getContext("2d")!.drawImage(c,0,0);
      paint.current=(s:number)=>{
        ctx.drawImage(background,0,0);
      if (trial) {
        line(slice(route, 0, s), "#677e9c", 7);
        line(
          slice(route, s, Math.min(length(route), s + trial.frame.extent)),
          "#ffb542",
          10,
        );
      }
      const [u, v] = pt(position(route, s));
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(u, v, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#174bee";
      ctx.fillText("✚", u - 7, v + 6);
      };
      paint.current(current.current);
    }
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(c);
    return () => resize.disconnect();
  }, [features, zoom, route, light, trial?.frame.extent]);
  return (
    <>
      <canvas className="map-host" ref={ref} />
      {trial && <TrialMarkers overlay={trial} zoom={zoom} />}
      <div className="map-ctrl">
        <small>2D</small>
        <button
          aria-label="Zoom in"
          onClick={() => z(Math.min(5, zoom * 1.25))}
        >
          <Plus />
        </button>
        <button
          aria-label="Zoom out"
          onClick={() => z(Math.max(0.6, zoom / 1.25))}
        >
          <Minus />
        </button>
      </div>
    </>
  );
}
