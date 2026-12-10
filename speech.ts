import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { speakSystem } from "./recording";
import { forSpeech, speechParts } from "./speakable";
import { diagnosticCode, type Trace } from "./diagnostics";
import type { rpcContract } from "./server";
import { defaultVoice, edgeVoices, isEdgeVoice, type EdgeVoice, type Voice } from "./voice-options";
import { appText, cachedLang, rememberLang } from "./i18n-app";

const VOICE = "jarvis-voice:voice";
const RATE = "jarvis-voice:rate";

// A voice id saved by an older version (one that is no longer offered) is ignored.
function savedVoice(): Voice | null {
  const saved = localStorage.getItem(VOICE);
  return saved === "system" || isEdgeVoice(saved) ? saved : null;
}

export function useSpeechOutput(rpc: PluginRpcClient<typeof rpcContract>, connected: boolean, trace: Trace) {
  const [voices, setVoices] = useState<EdgeVoice[]>([]);
  const [language, setLanguage] = useState(cachedLang);
  const [preference, setPreference] = useState(savedVoice);
  const [rate, setRate] = useState(() => {
    const value = Number(localStorage.getItem(RATE));
    return value >= 0.8 && value <= 1.2 ? value : 1;
  });
  const [status, setStatus] = useState("");
  const [playing, setPlaying] = useState(false);
  const generation = useRef(0);
  const playback = useRef<{ player: HTMLAudioElement; url: string } | null>(null);
  // Voices of the interface language come first in the list.
  const available = [...voices].sort((left, right) =>
    Number(edgeVoices[right].lang === language) - Number(edgeVoices[left].lang === language));
  const selected: Voice = preference ?? (voices.includes(defaultVoice[language]) ? defaultVoice[language] : available[0]) ?? "system";

  const refreshVoices = useCallback(async () => {
    const options = await rpc.call("voice_options");
    setVoices(options.voices);
    setLanguage(options.language);
    rememberLang(options.language);
  }, [rpc]);

  useEffect(() => {
    if (!connected) return;
    const refresh = () => { void refreshVoices().catch(() => undefined); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { window.removeEventListener("focus", refresh); };
  }, [connected, refreshVoices]);

  const stop = useCallback(() => {
    generation.current++;
    if (playback.current) {
      playback.current.player.pause();
      URL.revokeObjectURL(playback.current.url);
      playback.current = null;
    }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    setPlaying(false);
  }, []);

  useEffect(() => stop, [stop]);

  const say = useCallback((text: string, attemptId?: string, question = false) => {
    stop();
    setStatus("");
    const parts = speechParts(forSpeech(text));
    if (!parts[0]) return;
    const speechAttempt = attemptId ?? crypto.randomUUID();
    const details = { attemptId: speechAttempt, voice: selected };
    const request = generation.current;
    const current = () => request === generation.current;
    const fail = (code: string, message: string) => {
      if (!current()) return;
      trace("speech.failed", { ...details, code });
      stop();
      setStatus(message);
    };
    trace("speech.requested", question ? { ...details, code: "question" } : details);
    setPlaying(true);
    // The server voice can fail for a moment (a busy server, a relay hiccup). Try once more, then speak this part
    // with the system voice: a silent assistant is worse than a different voice.
    const pending = new Map<number, ReturnType<typeof synthesizePart>>();
    function synthesizePart(index: number) {
      const synthesize = () => rpc.call("synthesize", { voice: selected as EdgeVoice, text: parts[index]!, rate });
      return synthesize().catch((cause: unknown) => {
        if (!current()) throw cause;
        return new Promise((wait) => setTimeout(wait, 500)).then(() => { if (!current()) throw cause; return synthesize(); });
      });
    }
    function prefetch(index: number) {
      if (parts[index] && !pending.has(index)) pending.set(index, synthesizePart(index));
      pending.get(index)?.catch(() => undefined);
    }
    // A failed prefetch gets a fresh attempt when its part is due: the server may be free by then.
    function synthesized(index: number) {
      const early = pending.get(index);
      return early ? early.catch(() => { if (!current()) throw new Error("stale"); return synthesizePart(index); }) : synthesizePart(index);
    }
    function playPart(index: number) {
      if (!current()) return;
      const piece = parts[index];
      if (!piece) {
        trace("speech.finished", details);
        stop();
        return;
      }
      const started = () => { if (current() && !index) trace("speech.started", details); };
      if (selected === "system") {
        speakSystem(piece, rate, { started, finished: () => playPart(index + 1),
          failed: () => fail("system-voice", appText(language, "systemVoiceFailed")) });
        return;
      }
      void synthesized(index).then(async ({ audio, mime }) => {
        if (!current()) return;
        // Synthesize the next part while this one plays.
        prefetch(index + 1);
        const wave = Uint8Array.from(atob(audio), (octet) => octet.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([wave], { type: mime }));
        const player = new Audio(url);
        playback.current = { player, url };
        player.onended = () => {
          if (!current()) return;
          URL.revokeObjectURL(url);
          playback.current = null;
          playPart(index + 1);
        };
        player.onerror = () => fail("audio-player", appText(language, "playbackFailed"));
        await player.play();
        started();
      }).catch((cause: unknown) => {
        if (!current()) return;
        trace("speech.fallback", { ...details, code: diagnosticCode(cause) });
        setStatus(appText(language, "speechFallback"));
        speakSystem(piece, rate, { started, finished: () => playPart(index + 1),
          failed: () => fail("system-voice", appText(language, "speechFailed")) });
      });
    }
    playPart(0);
  }, [language, rate, rpc, selected, stop, trace]);

  return { available, language, selected, rate, status, playing, say, stop, refreshVoices,
    select(voice: Voice) {
      stop();
      setStatus("");
      localStorage.setItem(VOICE, voice);
      setPreference(voice);
    },
    changeRate(next: number) {
      localStorage.setItem(RATE, String(next));
      setRate(next);
    },
  };
}
