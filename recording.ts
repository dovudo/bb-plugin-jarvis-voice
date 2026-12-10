import type { Lang } from "./i18n";
export const MAX_RECORDING_MS = 4 * 60_000;

type StopReason = "manual" | "cancel" | "escape" | "blur" | "hidden" | "unmount" | "time-limit" | "microphone-error" | "stream-ended";

export function startCapture(
  onStop: (clip: Blob | null, reason: StopReason) => void, onError: (cause: unknown) => void, onReady?: () => void,
) {
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let stopped = false;
  let discard = false;
  let stopReason: StopReason = "stream-ended";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const chunks: Blob[] = [];

  function stop(cancel = false, reason: StopReason = cancel ? "cancel" : "manual") {
    if (stopped) return;
    stopped = true;
    discard = cancel;
    stopReason = reason;
    clearTimeout(timer);
    if (recorder?.state === "recording") recorder.stop();
    else {
      if (recorder) recorder.onstop = null;
      onStop(null, reason);
    }
    stream?.getTracks().forEach((track) => track.stop());
  }

  async function open() {
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new DOMException("Microphone is not supported in this client.", "NotSupportedError");
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      if (stopped) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const options = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];
      const mimeType = options.find((type) => MediaRecorder.isTypeSupported(type));
      // A low bitrate keeps a four-minute command within the transcription upload limit.
      recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        if (!stopped) {
          stopped = true;
          clearTimeout(timer);
          stream?.getTracks().forEach((track) => track.stop());
        }
        onStop(discard ? null : new Blob(chunks, { type: recorder?.mimeType || mimeType || "audio/webm" }), stopReason);
      };
      recorder.onerror = () => {
        stop(true, "microphone-error");
        // The caller shows its own translated text for this name.
        onError(Object.assign(new Error("The microphone recording was interrupted."), { name: "RecordingInterrupted" }));
      };
      recorder.start();
      onReady?.();
      timer = setTimeout(() => stop(false, "time-limit"), MAX_RECORDING_MS);
    } catch (cause) {
      // The caller stores the stop function before a synchronous API error is reported.
      await Promise.resolve();
      if (stopped) return;
      stop(true, "microphone-error");
      onError(cause);
    }
  }

  void open();
  return stop;
}

export function audioBase64(clip: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.readAsDataURL(clip);
  });
}

export function speakSystem(text: string, rate: number, callbacks: { started(): void; finished(): void; failed(): void }, lang: Lang = "en") {
  if (!("speechSynthesis" in window)) {
    callbacks.failed();
    return;
  }
  const synth = window.speechSynthesis;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  // The system voice follows the language of the text: an agent may answer in either. Text with no letters of
  // either language (a number, a time) is read in the default language.
  const russianText = /[\u0400-\u04FF]/.test(text) || (lang === "ru" && !/[a-z]/i.test(text));
  utterance.lang = russianText ? "ru-RU" : "en-US";
  utterance.rate = rate;
  utterance.onstart = callbacks.started;
  utterance.onend = callbacks.finished;
  utterance.onerror = (event) => {
    if (event.error !== "canceled" && event.error !== "interrupted") callbacks.failed();
  };
  const voices = synth.getVoices();
  const wanted = russianText ? /^ru[-_]/i : /^en[-_]US/i;
  const match = voices.find((voice) => voice.localService && wanted.test(voice.lang))
    ?? voices.find((voice) => wanted.test(voice.lang));
  if (match) utterance.voice = match;
  synth.speak(utterance);
}
