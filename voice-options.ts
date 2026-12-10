import type { Lang } from "./i18n";

// Microsoft Edge neural voices (edge-tts, no API key). The English ones are multilingual and read Russian text too.
export const edgeVoices = {
  "edge-ava": { name: "Ava", voice: "en-US-AvaMultilingualNeural", lang: "en" },
  "edge-andrew": { name: "Andrew", voice: "en-US-AndrewMultilingualNeural", lang: "en" },
  "edge-emma": { name: "Emma", voice: "en-US-EmmaMultilingualNeural", lang: "en" },
  "edge-svetlana": { name: "Svetlana", voice: "ru-RU-SvetlanaNeural", lang: "ru" },
  "edge-dmitry": { name: "Dmitry", voice: "ru-RU-DmitryNeural", lang: "ru" },
} as const;
export type EdgeVoice = keyof typeof edgeVoices;
export const edgeVoiceIds = ["edge-ava", "edge-andrew", "edge-emma", "edge-svetlana", "edge-dmitry"] as const satisfies readonly EdgeVoice[];
export const isEdgeVoice = (voice: unknown): voice is EdgeVoice => typeof voice === "string" && Object.hasOwn(edgeVoices, voice);
// "system" is the browser's own voice: the choice of last resort and the fallback when Microsoft does not answer.
export type Voice = EdgeVoice | "system";
export const defaultVoice: Record<Lang, EdgeVoice> = { en: "edge-ava", ru: "edge-svetlana" };
// When Microsoft does not answer for the chosen voice (voices get overloaded one at a time), the same phrase is asked
// from these, in order. A stand-in has the same gender first; the multilingual English voices read Russian too, and
// they answer when both Russian voices are down together.
export const standIns: Record<EdgeVoice, readonly EdgeVoice[]> = {
  "edge-ava": ["edge-emma", "edge-andrew"],
  "edge-andrew": ["edge-ava", "edge-emma"],
  "edge-emma": ["edge-ava", "edge-andrew"],
  "edge-svetlana": ["edge-ava", "edge-emma"],
  "edge-dmitry": ["edge-andrew", "edge-ava"],
};
export const voiceLabel = (voice: EdgeVoice) => `${edgeVoices[voice].name} · Microsoft`;
