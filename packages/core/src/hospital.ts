import type { Triage, Hospital, Rank } from "../../protocol/src/index.ts";
import { clamp } from "./geo.ts";
export const rules: Record<Triage["complaint"], [string[], string[]]> = {
  TRAUMA: [
    ["TRAUMA_CENTER", "BLOOD_BANK"],
    ["CT", "ICU"],
  ],
  CARDIAC: [["CATH_LAB"], ["ICU"]],
  STROKE: [["CT", "STROKE_UNIT"], ["ICU"]],
  OBSTETRIC: [["OBSTETRICS"], ["NICU", "BLOOD_BANK"]],
  PEDIATRIC: [["PEDIATRIC_ER"], ["ICU"]],
  BURNS: [["BURN_UNIT"], ["ICU"]],
  RESPIRATORY: [["VENTILATOR"], ["ICU"]],
  POISONING: [["ICU"], []],
  GENERAL_MEDICAL: [[], ["ICU"]],
};
const flags = {
  NEEDS_BLOOD: "BLOOD_BANK",
  TRAUMA_TEAM: "TRAUMA_CENTER",
  CATH_LAB: "CATH_LAB",
  STROKE_TEAM: "STROKE_UNIT",
  VENTILATOR: "VENTILATOR",
  ISOLATION: "ISOLATION",
};
export function rank(
  triage: Triage,
  hospitals: Hospital[],
  times: Record<string, number>,
  declined: string[],
  now: number,
) {
  const [must, preferred] = rules[triage.complaint];
  const req = [
    ...new Set(["ED", ...must, ...triage.flags.map((f) => flags[f])]),
  ];
  const weights = {
    IMMEDIATE: [0.5, 0.25, 0.15, 0.1],
    URGENT: [0.4, 0.25, 0.2, 0.15],
    DELAYED: [0.25, 0.3, 0.25, 0.2],
  }[triage.category];
  const result: Rank[] = hospitals.map((h) => {
    const eta = times[h.id],
      unverified = h.updated <= 0,
      age = unverified ? Infinity : Math.max(0, (now - h.updated) / 60000);
    const complaintDivert =
      !!h.diversionByComplaint?.[triage.complaint] ||
      !!h.diversionByComplaint?.all;
    const excluded = req
      .filter((c) => !h.caps.includes(c))
      .map((c) => "Missing " + c);
    if (!Number.isFinite(eta)) excluded.push("No route");
    if (h.divert || complaintDivert)
      excluded.push(
        complaintDivert && !h.divert
          ? `On ${triage.complaint} diversion`
          : "On diversion",
      );
    if (!h.available) excluded.push("No ED bays");
    if (req.includes("ICU") && !h.icu) excluded.push("No ICU beds");
    if (req.includes("VENTILATOR") && !h.vents) excluded.push("No ventilators");
    if (req.includes("NICU") && h.nicu === 0) excluded.push("No NICU beds");
    if (declined.includes(h.id)) excluded.push("Declined");
    const capFactors = [Math.min(1, h.available / Math.max(1, h.total * 0.5))];
    if (req.includes("ICU") || preferred.includes("ICU"))
      capFactors.push(Math.min(1, h.icu / 4));
    if (req.includes("VENTILATOR")) capFactors.push(Math.min(1, h.vents / 2));
    const components = [
      Math.exp(-eta / 600),
      capFactors.reduce((a, b) => a + b, 0) / capFactors.length,
      preferred.length
        ? preferred.filter((c) => h.caps.includes(c)).length / preferred.length
        : 1,
      unverified ? 0 : clamp((120 - age) / 105, 0, 1),
    ];
    return {
      id: h.id,
      eta,
      score: components.reduce((a, b, i) => a + b * weights[i], 0),
      components,
      reasons: [
        ...req.filter((c) => h.caps.includes(c)),
        h.available + "/" + h.total + " ED bays",
      ],
      warnings: unverified
        ? ["Capacity unverified · confirm by phone or hospital portal"]
        : age > 15
          ? ["Capacity updated " + Math.floor(age) + " min ago"]
          : [],
      excluded,
    };
  });
  if (result.every((h) => h.excluded.length))
    for (const r of result) {
      if (
        hospitals.find((h) => h.id === r.id)?.caps.includes("ED") &&
        !declined.includes(r.id)
      ) {
        r.fallback = true;
        r.warnings.push("Capability gap · medical control advice required");
      }
    }
  return result.sort(
    (a, b) =>
      Number(!!a.excluded.length) - Number(!!b.excluded.length) ||
      (a.fallback || b.fallback ? a.eta - b.eta : b.score - a.score),
  );
}
