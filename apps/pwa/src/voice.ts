import {
  isCrewAhead,
  type Alert,
} from "../../../packages/protocol/src/index.ts";
const en = {
  CREW_AHEAD: "Ambulance approaching behind you — please clear the lane",
  A1: "An ambulance is approaching. Plan to give way safely.",
  SAME: "Ambulance approaching from behind. Keep left and slow down.",
  ONCOMING: "Ambulance approaching ahead. Give way safely.",
  CROSS: "Ambulance crossing ahead. Stop safely at the junction.",
  AMBIGUOUS: "Ambulance approaching. Give way safely.",
  A3: "Ambulance very close. Give way safely.",
  CLEAR: "Ambulance no longer on your route.",
};
const hi: typeof en = {
  CREW_AHEAD: "पीछे से एम्बुलेंस आ रही है — कृपया रास्ता खाली करें।",
  A1: "एम्बुलेंस आ रही है। सुरक्षित तरीके से रास्ता देने की तैयारी करें।",
  SAME: "पीछे से एम्बुलेंस आ रही है। बाईं ओर रहें और गति धीमी करें।",
  ONCOMING: "सामने से एम्बुलेंस आ रही है। सुरक्षित तरीके से रास्ता दें।",
  CROSS: "आगे एम्बुलेंस सड़क पार कर रही है। चौराहे पर सुरक्षित रूप से रुकें।",
  AMBIGUOUS: "एम्बुलेंस आ रही है। सुरक्षित तरीके से रास्ता दें।",
  A3: "एम्बुलेंस बहुत पास है। सुरक्षित तरीके से रास्ता दें।",
  CLEAR: "एम्बुलेंस अब आपके रास्ते पर नहीं है।",
};
export const packs = {
  en: { lang: "en-IN", strings: en },
  hi: { lang: "hi-IN", strings: hi },
};
export type Language = keyof typeof packs;
export const message = (a: Alert, lang: Language) => {
  if (isCrewAhead(a)) return packs[lang].strings.CREW_AHEAD;
  const base = packs[lang].strings[a.stage === "A2" ? a.dir : a.stage];
  if ((a.convoyCount ?? 1) > 1 && a.stage !== "CLEAR") {
    return lang === "hi"
      ? `${a.convoyCount} एम्बुलेंस आ रही हैं। ${base}`
      : `${a.convoyCount} ambulances approaching. ${base}`;
  }
  return base;
};
export function speak(value: string, lang: Language, onError: () => void) {
  if (!("speechSynthesis" in window)) {
    onError();
    return;
  }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(value);
  u.lang = packs[lang].lang;
  u.rate = 0.98;
  const voices = speechSynthesis.getVoices();
  const v =
    voices.find((v) => v.lang === u.lang) ??
    voices.find((v) => v.lang.startsWith(lang));
  if (voices.length && !v) {
    onError();
    return;
  }
  if (v) u.voice = v;
  u.onerror = (e) => {
    if (e.error !== "interrupted" && e.error !== "canceled") onError();
  };
  speechSynthesis.speak(u);
}
