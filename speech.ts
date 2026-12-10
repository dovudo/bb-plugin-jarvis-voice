import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { speakSystem } from "./recording";
import { forSpeech, speechParts } from "./speakable";
import { diagnosticCode, type Trace } from "./diagnostics";
import type { rpcContract } from "./server";
import { defaultVoice, edgeVoices, isEdgeVoice, type EdgeVoice, type Voice } from "./voice-options";
import { appText, cachedLang, rememberLang } from "./i18n-app";

const VOICE = "jarvis-voice:voice";
const VOICES = "jarvis-voice:voices";
const RATE = "jarvis-voice:rate";
// How many parts beyond the current one are synthesized in advance.
const PARTS_AHEAD = 2;

// The reason the server gave when Microsoft did not produce the audio, for the journal.
function synthesisFailure(cause: unknown) {
  const message = cause instanceof Error ? cause.message : "";
  return /Speech synthesis failed \(([a-zA-Z0-9-]{1,32})\)/.exec(message)?.[1] ?? (/not installed/.test(message) ? "not-installed" : null);
}

// The voices this server offered last time. Without them a phrase spoken right after the window opens, before the
// server has answered, would go to the system voice.
function knownVoices(): EdgeVoice[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(VOICES) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isEdgeVoice) : [];
  } catch {
    return [];
  }
}

// A voice id saved by an older version (one that is no longer offered) is ignored.
function savedVoice(): Voice | null {
  const saved = localStorage.getItem(VOICE);
  return saved === "system" || isEdgeVoice(saved) ? saved : null;
}

export function useSpeechOutput(rpc: PluginRpcClient<typeof rpcContract>, connected: boolean, trace: Trace) {
  const [voices, setVoices] = useState(knownVoices);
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
    localStorage.setItem(VOICES, JSON.stringify(options.voices));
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
    // Microsoft is slow at times, so the parts ahead are synthesized while the current one plays. A part that fails is
    // spoken with the system voice, and only that part: the next one goes to the server voice again.
    const pending = new Map<number, Promise<{ audio: string; mime: string; voice: EdgeVoice; elapsedMs: number }>>();
    function synthesizePart(index: number) {
      const began = performance.now();
      const synthesize = () => rpc.call("synthesize", { voice: selected as EdgeVoice, text: parts[index]!, rate });
      return synthesize().catch((cause: unknown) => {
        // The server has already retried Microsoft. A second request helps only when this one did not get through
        // (a relay hiccup, a server restart); the server answers it from its cache if the audio is ready by then.
        // "aborted" is the server dropping a request, not Microsoft failing.
        if (!current() || (synthesisFailure(cause) ?? "aborted") !== "aborted") throw cause;
        return new Promise((wait) => setTimeout(wait, 500)).then(() => { if (!current()) throw cause; return synthesize(); });
      }).then((result) => ({ ...result, elapsedMs: Math.round(performance.now() - began) }));
    }
    function prefetch(index: number) {
      if (!parts[index] || pending.has(index)) return;
      const request = synthesizePart(index);
      request.catch(() => undefined);
      pending.set(index, request);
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
          failed: () => fail("system-voice", appText(language, "systemVoiceFailed")) }, language);
        return;
      }
      for (let ahead = 0; ahead <= PARTS_AHEAD; ahead++) prefetch(index + ahead);
      void pending.get(index)!.then(async ({ audio, mime, voice, elapsedMs }) => {
        if (!current()) return;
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
        if (!current()) return;
        // The journal records the voice that really spoke each part.
        trace("speech.part", { ...details, voice, part: index, bytes: wave.length, elapsedMs });
        if (voice !== selected) setStatus(appText(language, "speechStandIn", { voice: edgeVoices[selected as EdgeVoice].name, other: edgeVoices[voice].name }));
      }).catch((cause: unknown) => {
        if (!current()) return;
        trace("speech.fallback", { ...details, part: index, code: synthesisFailure(cause) ?? diagnosticCode(cause) });
        setStatus(appText(language, "speechFallback"));
        speakSystem(piece, rate, { started, finished: () => playPart(index + 1),
          failed: () => fail("system-voice", appText(language, "speechFailed")) }, language);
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
