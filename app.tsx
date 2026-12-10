import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  definePluginApp, useBbContext, useBbNavigate, useComposers, useRealtime, useRealtimeConnectionState, useRpc, useSdk,
  useSidebarSplitLayout,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { audioBase64, startCapture } from "./recording";
import { revealText } from "./reveal";
import { useDiagnostics } from "./client-diagnostics";
import { diagnosticCode, type InputSource } from "./diagnostics";
import { useSpeechOutput } from "./speech";
import { voiceLabel, type Voice } from "./voice-options";
import { appText, cachedLang, type Tr } from "./i18n-app";
import { graveKey, isCommandKey, isToggleRecordingKey, readChord, recordChord, releasesCommand, saveChord } from "./shortcuts";
import { Conversation, Desk, JarvisPage, QuestionCard, useDeskOutlet } from "./desk";
import type { QuestionGroup, rpcContract } from "./server";

type Target = { id: string; title: string; interactionId?: string; question?: { groups: QuestionGroup[]; speech: string } };
type Notice = Target & { key: string; text: string; kind: string; open?: boolean };
type Announcement = { text: string; attemptId?: string; question?: boolean; key?: string };
const VOICE_SOURCES: InputSource[] = ["grave", "f8", "ctrl-alt-j", "custom", "toggle-key", "palette", "button"];
type Context = { threadId: string | null; projectId: string | null; bound: Target | null };
type Command = Context & { text: string };
type Mode = "dictation" | "command";
type Recording = { clip: Blob; mode: Mode; composer?: PluginComposerApi; context: Context; attemptId: string; source: InputSource };
type HeldKey = { code: string; key: string; mode: Mode; composer?: PluginComposerApi;
  timer?: ReturnType<typeof setTimeout>; started: boolean; modifiers: string[]; attemptId: string; source: InputSource;
};

const PANEL_COMMAND = "jarvis-voice:panel";
const RECORD_COMMAND = "jarvis-voice:record";
const CLIENT_KEY = "jarvis-voice:client";
const TARGET_KEY = "jarvis-voice:target";
const VOICE_KEY = "jarvis-voice:sound";
const HOLD_MS = 280;
const TUCK_MS = 4000; // idle time before the launcher slides behind the edge
const EDGE_PX = 16; // how close to the right edge the pointer brings it back

function savedClient(): string {
  const previous = sessionStorage.getItem(CLIENT_KEY);
  if (previous) return previous;
  const id = crypto.randomUUID();
  sessionStorage.setItem(CLIENT_KEY, id);
  return id;
}

// How long the other panes stay dimmed after Jarvis shows a thread, and how long bb gets to open the pane first.
const SPOTLIGHT_MS = 2500;
const SPOTLIGHT_DELAY_MS = 450;

// bb opens a thread at a message when toThread gets messageSeq: it loads older history, scrolls and highlights the
// message. The option is newer than the SDK types this plugin builds against; an older bb ignores it and just opens
// the thread.
type ShowOptions = { split?: boolean; messageSeq?: number };
function showThread(navigation: { toThread(threadId: string, options?: { split?: boolean }): void }, threadId: string, options: ShowOptions) {
  (navigation as { toThread(threadId: string, options?: ShowOptions): void }).toThread(threadId, options);
}

function savedTarget(): Target | null {
  try {
    const target = JSON.parse(sessionStorage.getItem(TARGET_KEY) ?? "null");
    return target && typeof target.id === "string" && typeof target.title === "string" ? target : null;
  } catch {
    return null;
  }
}

function Overlay() {
  const rpc = useRpc<typeof rpcContract>();
  const route = useBbContext();
  const composers = useComposers();
  const navigation = useBbNavigate();
  const sdk = useSdk();
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const connection = useRealtimeConnectionState();
  const outlet = useDeskOutlet();
  const [clientId] = useState(savedClient);
  const trace = useDiagnostics(rpc, clientId, connection === "connected");
  const speech = useSpeechOutput(rpc, connection === "connected", trace);
  const lang = speech.language;
  const tr: Tr = (key, vars) => appText(lang, key, vars);
  // Long-lived callbacks and key handlers read the current language through this ref.
  const phrase = useRef(tr);
  phrase.current = tr;
  const [bound, setBound] = useState(savedTarget);
  const [enabled, setEnabled] = useState(() => localStorage.getItem(VOICE_KEY) !== "off");
  const [focused, setFocused] = useState(() => document.hasFocus() && !document.hidden);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [open, setOpen] = useState(false);
  // The launcher rests behind the right edge. It is shown for a few seconds after load and after each wake().
  const [awake, setAwake] = useState(true);
  const [nudge, setNudge] = useState(0);
  const [near, setNear] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const dock = useRef<HTMLDivElement>(null);
  const tuckedRef = useRef(false);
  const wake = useCallback(() => { setAwake(true); setNudge((value) => value + 1); }, []);
  const [capturing, setCapturing] = useState<Mode | null>(null);
  const [microphoneReady, setMicrophoneReady] = useState(false);
  const [retry, setRetry] = useState<Recording | null>(null);
  const activeCapture = useRef<{ mode: Mode; attemptId: string } | null>(null);
  const microphoneOpen = useRef(false);
  const [transcribing, setTranscribing] = useState(0);
  const [routing, setRouting] = useState(false);
  const [draft, setDraft] = useState("");
  const [replyDraft, setReplyDraft] = useState<{ interactionId: string; text: string } | null>(null);
  const [heard, setHeard] = useState("");
  const [muted, setMuted] = useState("");
  const deferred = useRef(new WeakSet<Announcement>());
  const [message, setMessage] = useState("");
  const [notices, setNotices] = useState<Notice[]>([]);
  const [unread, setUnread] = useState(false);
  const [error, setError] = useState("");
  const [entries, setEntries] = useState<{ id: number; prompt: string; reply: string; question: boolean }[]>([]);
  const entryId = useRef(0);
  const [chord, setChord] = useState(readChord);
  const [assigning, setAssigning] = useState(false);
  const [keyStatus, setKeyStatus] = useState("");
  const lastRoute = useRef(route);
  const routingRef = useRef(false);
  const transcribingCommand = useRef(false);
  const dictations = useRef(Promise.resolve());
  const capture = useRef<ReturnType<typeof startCapture> | null>(null);
  const seen = useRef(new Set<string>());
  const newComposer = composers.find((composer) => composer.scope.kind === "new-thread");
  if (route.threadId || route.projectId) lastRoute.current = route;
  const currentRoute = outlet && !route.threadId ? lastRoute.current : route;
  const projectId = currentRoute.projectId ?? (!currentRoute.threadId ? newComposer?.selection?.projectId ?? null : null);
  const context = { threadId: currentRoute.threadId, projectId, bound };
  const options = useRef({ context, composers, enabled, chord, assigning });
  options.current = { context, composers, enabled, chord, assigning };

  const bind = useCallback((target: Target | null) => {
    options.current.context = { ...options.current.context, bound: target };
    if (target) sessionStorage.setItem(TARGET_KEY, JSON.stringify(target));
    else sessionStorage.removeItem(TARGET_KEY);
    setBound(target);
  }, []);

  const report = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause));
    setOpen(true);
  }, []);

  useEffect(() => {
    const update = () => setFocused(document.hasFocus() && !document.hidden);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  useEffect(() => {
    const next = announcements[0];
    if (!next || !enabled || capturing || transcribing || routing || speech.playing) return;
    // A reply to the user's own command is spoken even if they switched windows while waiting.
    // Unsolicited notices wait for focus so several open BB windows do not talk at once.
    if (!focused && !next.attemptId) {
      if (!deferred.current.has(next)) {
        deferred.current.add(next);
        trace("speech.deferred", { code: "unfocused" });
      }
      return;
    }
    setAnnouncements((items) => items.filter((item) => item !== next));
    speech.say(next.text, next.attemptId, next.question);
    // Other open BB windows hold the same notice; tell them it has been spoken here.
    if (next.key) void rpc.call("spoken", { clientId, key: next.key }).catch(() => undefined);
  }, [announcements, clientId, enabled, focused, capturing, transcribing, routing, rpc, speech.playing, speech.say, trace]);

  const receiveNotice = useCallback((item: Notice) => {
    if (seen.current.has(item.key)) return;
    seen.current.add(item.key);
    setNotices((current) => [...current.filter((notice) => notice.key !== item.key), item].slice(-12));
    setUnread(true);
    wake();
    const target = options.current.context.bound;
    if (item.interactionId && (!target || target.id === item.id)) {
      bind(item);
      setOpen(true);
    } else if (target?.id === item.id && target.interactionId && (item.kind === "done" || item.kind === "failed")) {
      bind({ id: item.id, title: item.title });
    }
    // A later phrase from the Jarvis thread: a result, a question, or a finished task.
    if (item.kind === "say") {
      setMessage(item.text);
      setEntries((items) => [...items, { id: ++entryId.current, prompt: "", reply: item.text, question: false }].slice(-10));
      // Every window receives the notice; only the one in front of the user follows "open".
      if (item.open && document.hasFocus()) navigationRef.current.toThread(item.id);
    }
    if (options.current.enabled) setAnnouncements((items) => [...items, { text: item.text, question: !!item.interactionId, key: item.key }]);
  }, [bind, wake]);

  useEffect(() => {
    if (connection !== "connected") return;
    let live = true;
    void rpc.call("notices", { clientId }).then(({ items, pending }) => {
      if (!live) return;
      for (const item of pending ?? []) receiveNotice(item);
      setNotices((current) => {
        const merged = new Map([...items, ...current].map((item) => [item.key, item]));
        return [...merged.values()].slice(-12);
      });
    }).catch(report);
    return () => { live = false; };
  }, [clientId, connection, receiveNotice, report, rpc]);

  useRealtime("notice", (raw) => {
    const payload = raw as { recipients?: string[]; item?: Notice } | null;
    if (payload?.item && payload.recipients?.some((id) => id === clientId || id === "*")) receiveNotice(payload.item);
  });

  // "Show it": the dispatcher asks this window to put a thread on screen. bb opens the pane, scrolls to the message
  // and highlights it; the spotlight then dims the other panes for a moment so the eye finds the new one.
  const spotlight = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stopReveal = useRef<() => void>(() => undefined);
  // The split panes of this window, to reuse the pane Jarvis opened last instead of adding one for every "show it".
  const layout = useSidebarSplitLayout();
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const shownPane = useRef<string | null>(null);
  // The thread whose pane is in the spotlight now. It is cleared before the next one and when the overlay goes away:
  // the dimming is shared by every window and must not be left on.
  const lit = useRef<string | null>(null);
  const sdkRef = useRef(sdk);
  sdkRef.current = sdk;
  const dim = useCallback((threadId: string, action: "spotlight" | "clear-spotlight") => {
    lit.current = action === "spotlight" ? threadId : lit.current === threadId ? null : lit.current;
    void sdkRef.current.threads.paneAction({ threadId, action }).catch(() => undefined);
  }, []);
  const endSpotlight = useCallback(() => {
    spotlight.current.forEach(clearTimeout);
    spotlight.current = [];
    if (lit.current) dim(lit.current, "clear-spotlight");
  }, [dim]);
  useEffect(() => () => { endSpotlight(); stopReveal.current(); }, [endSpotlight]);
  useRealtime("show", (raw) => {
    const payload = raw as { recipients?: string[]; threadId?: string; split?: boolean; messageSeq?: number; phrases?: unknown } | null;
    const { threadId, messageSeq } = payload ?? {};
    if (!threadId) return;
    // The window the user spoke from shows it; when the server does not know one, the window in front of the user.
    if (!payload?.recipients?.includes(clientId) && !(payload?.recipients?.includes("*") && document.hasFocus())) return;
    const split = payload?.split !== false;
    // While the pane Jarvis opened is still the focused one, the next thread takes its place.
    const panes = layoutRef.current?.panes ?? [];
    const focused = panes.find((pane) => pane.isFocused)?.threadId ?? null;
    const reuse = split && shownPane.current !== null && focused === shownPane.current && focused !== threadId;
    // A thread that was already open in a pane is the user's own pane: bb only focuses it, and it is never reused.
    const alreadyOpen = panes.some((pane) => pane.threadId === threadId);
    showThread(navigationRef.current, threadId, { split: split && !reuse, ...(Number.isInteger(messageSeq) && messageSeq! >= 0 ? { messageSeq } : {}) });
    shownPane.current = split && !alreadyOpen ? threadId : null;
    wake();
    // The quick panel sits over the top-right corner, which is where the pane opens.
    setOpen(false);
    // Inside a long message, go on to the words the user asked about.
    stopReveal.current();
    const phrases = Array.isArray(payload?.phrases) ? payload.phrases.filter((phrase): phrase is string => typeof phrase === "string") : [];
    stopReveal.current = phrases.length ? revealText(threadId, phrases) : () => undefined;
    endSpotlight();
    if (!split) return;
    spotlight.current = [setTimeout(() => dim(threadId, "spotlight"), SPOTLIGHT_DELAY_MS),
      setTimeout(() => dim(threadId, "clear-spotlight"), SPOTLIGHT_DELAY_MS + SPOTLIGHT_MS)];
  });

  useRealtime("spoken", (raw) => {
    const key = (raw as { key?: string } | null)?.key;
    if (key) setAnnouncements((items) => items.filter((item) => item.key !== key));
  });

  const run = useCallback(async (command: Command, source: InputSource, attemptId: string = crypto.randomUUID()) => {
    if (routingRef.current) return;
    routingRef.current = true;
    setOpen(true);
    setError("");
    setRouting(true);
    setHeard(command.text);
    setMuted("");
    const started = performance.now();
    trace("command.sent", { attemptId, source });
    try {
      const commandTarget = command.bound;
      const boundQuestion = commandTarget?.interactionId;
      const replyTo = commandTarget?.interactionId
        ? { threadId: commandTarget.id, interactionId: commandTarget.interactionId } : null;
      const target = commandTarget && { id: commandTarget.id, title: commandTarget.title,
        ...(boundQuestion ? { interactionId: boundQuestion } : {}) };
      const result = await rpc.call("command", { ...command, bound: target, clientId, attemptId, ...(replyTo ? { replyTo } : {}) });
      trace("command.received", { attemptId, elapsedMs: Math.round(performance.now() - started) });
      setMessage(result.text);
      const question = !!result.link?.interactionId;
      if (result.link?.interactionId) seen.current.add(result.link.interactionId);
      if (result.clearQuestion && replyTo) seen.current.add(replyTo.interactionId);
      const entry = { id: ++entryId.current, prompt: command.text, reply: result.text, question };
      setEntries((items) => [...items, entry].slice(-10));
      if (result.link) {
        const latest = options.current.context.bound;
        const questionArrived = latest?.id === result.link.id && latest.interactionId
          && latest.interactionId !== boundQuestion && !question;
        if (!questionArrived) bind(result.link);
        if (result.open) navigation.toThread(result.link.id);
      }
      if (options.current.enabled) {
        const response = { text: result.text, attemptId, question };
        setAnnouncements((items) => replyTo && !question ? [response, ...items] : [...items, response]);
      } else {
        trace("speech.skipped", { attemptId, code: "sound-off" });
        if (VOICE_SOURCES.includes(source)) setMuted(result.text);
      }
    } catch (cause) {
      trace("command.failed", { attemptId, code: diagnosticCode(cause), elapsedMs: Math.round(performance.now() - started) });
      report(cause);
    } finally {
      routingRef.current = false;
      setRouting(false);
    }
  }, [bind, clientId, navigation, report, rpc, trace]);

  const recognize = useCallback((recording: Recording) => {
    const { clip, mode, composer, context: commandContext, attemptId, source } = recording;
    if (mode === "command" && (routingRef.current || transcribingCommand.current)) return;
    setRetry(null);
    setError("");
    setTranscribing((active) => active + 1);
    if (mode === "command") transcribingCommand.current = true;

    const transcribe = async () => {
      const started = performance.now();
      try {
        const mime = clip.type.split(";")[0] as "audio/webm" | "audio/ogg" | "audio/mp4" | "audio/wav";
        const audio = await audioBase64(clip);
        trace("transcription.sent", { attemptId, mode, bytes: clip.size });
        const { text, error: misheard } = await rpc.call("transcribe", { audio, mime, attemptId, mode });
        trace("transcription.received", { attemptId, elapsedMs: Math.round(performance.now() - started) });
        if (misheard) {
          trace("transcription.failed", { attemptId, code: "foreign" });
          setRetry(recording);
          report(new Error(misheard));
          if (options.current.enabled) speech.say(misheard, attemptId);
          return;
        }
        if (!text.trim()) {
          trace("transcription.failed", { attemptId, code: "no-speech" });
          report(new Error(phrase.current("noSpeech")));
          return;
        }
        if (mode === "dictation") {
          composer?.insert(text.trim());
          trace("dictation.inserted", { attemptId });
        } else await run({ ...commandContext, text: text.trim() }, source, attemptId);
      } catch (cause) {
        trace("transcription.failed", { attemptId, code: diagnosticCode(cause), elapsedMs: Math.round(performance.now() - started) });
        setRetry(recording);
        report(cause);
      } finally {
        if (mode === "command") transcribingCommand.current = false;
        setTranscribing((active) => active - 1);
      }
    };
    if (mode === "dictation") dictations.current = dictations.current.then(transcribe);
    else void transcribe();
  }, [report, rpc, run, speech.say, trace]);

  const start = useCallback((mode: Mode, source: InputSource, composer?: PluginComposerApi,
    commandContext = options.current.context, attemptId: string = crypto.randomUUID()) => {
    if (capture.current) {
      trace("recording.blocked", { attemptId, mode, source, code: "recording-active" });
      return;
    }
    if (mode === "dictation" && !composer) {
      trace("recording.blocked", { attemptId, mode, source, code: "no-composer" });
      report(new Error(phrase.current("noComposer")));
      return;
    }
    if (mode === "command" && (routingRef.current || transcribingCommand.current)) {
      trace("recording.blocked", { attemptId, mode, source, code: "command-active" });
      report(new Error(phrase.current("commandBusy")));
      return;
    }
    speech.stop();
    setRetry(null);
    setError("");
    activeCapture.current = { mode, attemptId };
    setCapturing(mode);
    setMicrophoneReady(false);
    const requested = performance.now();
    trace("microphone.requested", { attemptId, mode, source });
    capture.current = startCapture((clip, reason) => {
      const wasReady = microphoneOpen.current;
      capture.current = null;
      activeCapture.current = null;
      microphoneOpen.current = false;
      setCapturing(null);
      setMicrophoneReady(false);
      const details = { attemptId, mode, elapsedMs: Math.round(performance.now() - requested) };
      if (clip && clip.size >= 100) {
        trace("recording.stopped", { ...details, bytes: clip.size, code: reason });
        recognize({ clip, mode, composer, context: commandContext, attemptId, source });
      } else {
        const code = clip ? "too-short" : reason === "manual" && !wasReady ? "before-microphone-ready" : reason;
        trace("recording.discarded", { ...details, ...(clip ? { bytes: clip.size } : {}), code });
      }
    }, (cause) => {
      trace("microphone.failed", { attemptId, mode, code: diagnosticCode(cause), elapsedMs: Math.round(performance.now() - requested) });
      const name = cause instanceof Error ? cause.name : "";
      if (name === "NotAllowedError") report(new Error(phrase.current("microphoneDenied")));
      else if (name === "NotSupportedError") report(new Error(phrase.current("microphoneUnsupported")));
      else if (name === "RecordingInterrupted") report(new Error(phrase.current("recordingInterrupted")));
      else report(cause);
    }, () => {
      microphoneOpen.current = true;
      setMicrophoneReady(true);
      trace("microphone.ready", { attemptId, mode, elapsedMs: Math.round(performance.now() - requested) });
    });
  }, [recognize, report, speech.stop, trace]);
  const callbacks = useRef({ start });
  callbacks.current = { start };

  function getComposer() {
    const { context, composers } = options.current;
    return [...composers].reverse().find((composer) =>
      context.threadId ? composer.scope.kind === "thread" && composer.scope.threadId === context.threadId
        : composer.scope.kind === "new-thread");
  }

  useEffect(() => {
    let held: HeldKey | null = null;
    trace("client.ready", { code: document.hasFocus() ? "focused" : "unfocused" });
    const toggle = () => setOpen((value) => !value);
    const toggleRecording = (source: "toggle-key" | "palette") => {
      const attemptId = activeCapture.current?.attemptId ?? crypto.randomUUID();
      trace("shortcut.matched", { attemptId, mode: "command", source, code: capture.current ? "stop" : "start" });
      setOpen(true);
      setKeyStatus(phrase.current("chordRecognized"));
      if (activeCapture.current?.mode === "command") capture.current?.();
      else if (!capture.current) callbacks.current.start("command", source, undefined, undefined, attemptId);
    };
    const onPaletteRecord = () => toggleRecording("palette");
    const down = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      if (options.current.assigning) {
        if (event.key === "Escape") { event.preventDefault(); setAssigning(false); setKeyStatus(""); return; }
        const assigned = recordChord(event);
        if (!assigned || event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        saveChord(assigned);
        trace("shortcut.assigned");
        setChord(assigned);
        setKeyStatus(phrase.current("chordAssigned", { label: assigned.label }));
        setAssigning(false);
        return;
      }
      const command = isCommandKey(event, options.current.chord);
      if (!command && isToggleRecordingKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggleRecording("toggle-key");
        return;
      }
      const grave = graveKey(event) && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if (held?.code === event.code) { event.preventDefault(); event.stopPropagation(); return; }
      if (held || capture.current || event.repeat || !(grave || command)) return;
      const editor = event.target instanceof HTMLElement ? event.target.closest("[contenteditable=true]") : null;
      const composer = getComposer();
      // Only intercept a letter inside the BB composer. Other editable surfaces keep their own input.
      if (!command && (!composer || !editor?.closest("[data-promptbox-editor-content]"))) return;
      event.preventDefault();
      event.stopPropagation();
      const source = graveKey(event) ? "grave" : event.code === "F8" ? "f8"
        : event.code === "KeyJ" && event.ctrlKey && event.altKey ? "ctrl-alt-j" : "custom";
      const gesture: HeldKey = {
        code: event.code, key: event.key, mode: command ? "command" : "dictation", composer, started: false,
        modifiers: [event.metaKey && "Meta", event.ctrlKey && "Control", event.altKey && "Alt", event.shiftKey && "Shift"].filter((key) => typeof key === "string"),
        attemptId: crypto.randomUUID(), source,
      };
      trace("shortcut.matched", { attemptId: gesture.attemptId, mode: gesture.mode, source });
      held = gesture;
      wake();
      if (command) {
        setOpen(true);
        setKeyStatus(phrase.current("chordHold"));
      }
      const snapshot = options.current.context;
      gesture.timer = setTimeout(() => {
        gesture.started = true;
        if (command) setKeyStatus(phrase.current("recordingHeld"));
        callbacks.current.start(gesture.mode, gesture.source, gesture.composer, snapshot, gesture.attemptId);
      }, HOLD_MS);
    };
    const up = (event: KeyboardEvent) => {
      if (!held || !releasesCommand(held, event)) return;
      event.preventDefault();
      event.stopPropagation();
      const gesture = held;
      held = null;
      clearTimeout(gesture.timer);
      trace("shortcut.released", { attemptId: gesture.attemptId, mode: gesture.mode, source: gesture.source,
        code: gesture.started ? "held" : "tap" });
      if (gesture.started) {
        if (capture.current && !microphoneOpen.current && gesture.mode === "command") {
          setKeyStatus(phrase.current("microphoneStillOpening"));
        }
        capture.current?.();
      }
      else if (gesture.mode === "dictation" && gesture.key.length === 1) gesture.composer?.insert(gesture.key);
      else if (gesture.mode === "command") setOpen(true);
    };
    const cancel = (reason: "escape" | "blur" | "hidden" | "unmount") => {
      if (held) {
        clearTimeout(held.timer);
        trace("shortcut.cancelled", { attemptId: held.attemptId, mode: held.mode, source: held.source, code: reason });
      }
      held = null;
      capture.current?.(true, reason);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || (!held && !capture.current)) return;
      event.preventDefault();
      event.stopPropagation();
      cancel("escape");
    };
    const onBlur = () => {
      // The first permission dialog can take focus before the mic is ready.
      if (held || microphoneOpen.current) cancel("blur");
    };
    const onVisibilityChange = () => { if (document.hidden) cancel("hidden"); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener(PANEL_COMMAND, toggle);
    window.addEventListener(RECORD_COMMAND, onPaletteRecord);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", onBlur);
    return () => {
      cancel("unmount");
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener(PANEL_COMMAND, toggle);
      window.removeEventListener(RECORD_COMMAND, onPaletteRecord);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [trace]);

  const interactionId = bound?.interactionId;
  const replying = !!interactionId;

  const engaged = open || !!capturing || transcribing > 0 || routing || speech.playing || near || keyboardFocus || assigning;
  // Without a mouse there is no way to hover the edge, and a 10px tab is too small to tap.
  const [canTuck] = useState(() => typeof matchMedia !== "function" || matchMedia("(hover: hover)").matches);
  const tucked = canTuck && !engaged && !awake;
  tuckedRef.current = tucked;
  useEffect(() => {
    if (engaged) { setAwake(true); return; }
    const timer = setTimeout(() => setAwake(false), TUCK_MS);
    return () => clearTimeout(timer);
  }, [engaged, nudge]);
  useEffect(() => {
    const move = (event: MouseEvent) => {
      // Most pointer moves are far from the right edge: decide those without measuring layout.
      if (event.clientX < window.innerWidth - 80) return setNear(false);
      const box = dock.current?.getBoundingClientRect();
      if (!box) return setNear(false);
      const reach = tuckedRef.current ? EDGE_PX : box.width + 8;
      setNear(event.clientX >= window.innerWidth - reach && event.clientY >= box.top - 12 && event.clientY <= box.bottom + 12);
    };
    const leave = () => setNear(false);
    window.addEventListener("mousemove", move, { passive: true });
    document.documentElement.addEventListener("mouseleave", leave);
    return () => {
      window.removeEventListener("mousemove", move);
      document.documentElement.removeEventListener("mouseleave", leave);
    };
  }, []);
  const input = interactionId ? replyDraft?.interactionId === interactionId ? replyDraft.text : "" : draft;
  const changeInput = (text: string) => {
    if (interactionId) setReplyDraft({ interactionId, text });
    else setDraft(text);
  };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!input.trim() || routingRef.current || transcribingCommand.current || capture.current) return;
    void run({ ...context, text: input.trim() }, "typed");
    changeInput("");
  }

  const busyText = capturing && !microphoneReady ? tr("openingMicrophone") :
    capturing === "dictation" ? tr("dictating") : capturing ? tr("listening") :
    transcribing ? tr("transcribing") : routing ? tr("working") : "";
  const activeNotice = notices.find((item) => item.key === interactionId);
  const activeQuestion = bound?.question ?? activeNotice?.question;
  const questionSpeech = activeQuestion?.speech ?? activeNotice?.text;
  const activeCard = replying && <QuestionCard tr={tr} groups={activeQuestion?.groups ?? []} draft={input}
    fallback={questionSpeech} play={questionSpeech ? () => speech.say(questionSpeech, undefined, true) : undefined}
    choose={!routing && !transcribing && !capturing ? (number) => changeInput(tr("optionCommand", { number })) : undefined} />;
  const choicesOnly = activeQuestion?.groups.length && activeQuestion.groups.every((group) => !group.allowFreeText);

  const controls = (
    <div className="space-y-3">
      <form onSubmit={submit} className="flex min-w-0 flex-wrap items-center gap-2">
        <input value={input} onChange={(event) => changeInput(event.target.value)} aria-label={replying ? tr("answerLabel") : tr("commandLabel")}
          placeholder={replying ? choicesOnly ? tr("optionPlaceholder") : tr("answerPlaceholder") : tr("commandPlaceholder")}
          className="min-h-10 min-w-0 flex-1 basis-36 rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:outline focus-visible:outline-ring" />
        <Button className="h-10" type="submit" disabled={!input.trim() || routing || transcribingCommand.current || !!capturing}>{replying ? tr("sendAnswer") : tr("send")}</Button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className="h-9 rounded-lg" disabled={capturing === "dictation" || (routing && !capturing) || transcribingCommand.current}
          onClick={() => capture.current ? capture.current() : start("command", "button")}>
          <Icon name={capturing === "command" ? "Square" : "Mic"} className="size-4" />
          {capturing === "command" ? tr("finishRecording") : replying ? tr("answerByVoice") : tr("voiceCommand")}
        </Button>
        {getComposer() && !outlet && <Button variant="ghost" size="sm" disabled={capturing === "command"}
          onClick={() => capture.current ? capture.current() : start("dictation", "button", getComposer())}>
          {capturing === "dictation" ? tr("finishDictation") : tr("dictation")}
        </Button>}
        {speech.playing && <Button variant="ghost" size="sm" onClick={speech.stop}>
          <Icon name="VolumeX" className="size-4" /> {tr("stopSpeaking")}
        </Button>}
      </div>
      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      {muted && !enabled && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-sm">
        <Icon name="VolumeX" className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{tr("mutedReply")}</span>
        <Button size="sm" variant="outline" onClick={() => {
          const reply = muted;
          toggleSound();
          speech.say(reply);
        }}>{tr("unmuteAndPlay")}</Button>
      </div>}
      {retry && !capturing && !routing && <Button variant="outline" size="sm" onClick={() => {
        trace("transcription.retry", { attemptId: retry.attemptId, mode: retry.mode });
        recognize(retry);
      }}>
        {tr("retryTranscription")}
      </Button>}
    </div>
  );

  const activeTarget = bound ? (
    <div className="flex items-start gap-2 text-sm">
      <Button variant="outline" size="sm" className="min-w-0 flex-1 justify-start" onClick={() => navigation.toThread(bound.id)}>
        <Icon name="ArrowUpRight" className="size-4" />
        <span className="truncate">{bound.interactionId ? tr("questionPrefix") : ""}{bound.title}</span>
      </Button>
      <Button variant="ghost" size="sm" onClick={() => bind(replying ? { id: bound.id, title: bound.title } : null)}>
        {replying ? tr("backToCommands") : tr("reset")}
      </Button>
    </div>
  ) : <p className="text-sm text-muted-foreground">{tr("noTarget")}</p>;

  const recentNotices = notices.filter((item) => item.key !== interactionId);
  const events = recentNotices.length ? (
    <ul className="max-h-64 divide-y divide-border overflow-auto">
      {[...recentNotices].reverse().map((item) => <li key={item.key} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
        <p className="whitespace-pre-line break-words text-sm leading-relaxed">{item.text}</p>
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" size="sm" onClick={() => navigation.toThread(item.id)}>{tr("open")}</Button>
          {item.interactionId && <Button variant="ghost" size="sm" onClick={() => {
            bind(item);
            setMessage("");
          }}>{tr("reply")}</Button>}
          <Button variant="ghost" size="sm" onClick={() => speech.say(item.text, undefined, !!item.interactionId)}>{tr("listen")}</Button>
        </div>
      </li>)}
    </ul>
  ) : <p className="text-sm text-muted-foreground">{tr("noNotices")}</p>;

  function toggleSound() {
    localStorage.setItem(VOICE_KEY, enabled ? "off" : "on");
    setEnabled(!enabled);
    setMuted("");
    if (enabled) {
      setAnnouncements([]);
      speech.stop();
    }
  }
  const settings = (
    <div className="space-y-4">
      <label className="flex items-center justify-between gap-3 text-sm">
        {tr("speakReplies")}
        <input type="checkbox" checked={enabled} onChange={toggleSound} className="size-4 accent-current" />
      </label>
      <div className="space-y-2">
        <label className="flex flex-col gap-1.5 text-sm">
          {tr("voice")}
          <select value={speech.selected} onChange={(event) => speech.select(event.target.value as Voice)}
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
            {speech.available.map((voice) => <option key={voice} value={voice}>{voiceLabel(voice)}</option>)}
            {speech.selected !== "system" && !speech.available.includes(speech.selected) &&
              <option value={speech.selected} disabled>{tr("voiceUnavailable", { voice: voiceLabel(speech.selected) })}</option>}
            <option value="system">{tr("systemVoice")}</option>
          </select>
        </label>
        {!speech.available.length && <>
          <p className="text-xs leading-relaxed text-muted-foreground">{tr("noServerVoices")}</p>
          <Button variant="ghost" size="sm" onClick={() => { void speech.refreshVoices().catch(report); }}>
            {tr("refreshVoices")}
          </Button>
        </>}
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>{tr("rate")} <span className="text-xs text-muted-foreground">{speech.rate.toFixed(1)}×</span></span>
          <input type="range" min={0.8} max={1.2} step={0.1} value={speech.rate}
            onChange={(event) => speech.changeRate(Number(event.target.value))} className="w-28 accent-current" />
        </label>
        <Button variant="outline" size="sm" onClick={() => speech.playing ? speech.stop() : speech.say(tr("voiceSample"))}>
          <Icon name={speech.playing ? "Square" : "Volume2"} className="size-4" />
          {speech.playing ? tr("stop") : tr("playVoice")}
        </Button>
        {speech.status && <p role="status" className="text-sm text-destructive">{speech.status}</p>}
      </div>
      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{tr("holdForCommand")}</span>
          <kbd className="rounded border border-border bg-muted px-2 py-0.5 text-xs">{chord?.label ?? "⌃ ⌥ J / F8"}</kbd>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button variant="outline" size="sm" onClick={() => {
            if (!assigning) trace("shortcut.assignment-started");
            setAssigning(!assigning);
            setKeyStatus(assigning ? "" : tr("pressNewChord"));
          }}>{assigning ? tr("cancel") : tr("assign")}</Button>
          {chord && <Button variant="ghost" size="sm" onClick={() => {
            trace("shortcut.reset");
            saveChord(null);
            setChord(null);
            setAssigning(false);
            setKeyStatus("");
          }}>{tr("reset")}</Button>}
        </div>
        {keyStatus && <p role="status" className="text-xs text-muted-foreground">{keyStatus}</p>}
        <p className="text-xs text-muted-foreground">{tr("toggleRecordingHint")}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{tr("graveHint")}</p>
      </div>
    </div>
  );

  if (outlet) return createPortal(
    <Desk tr={tr} status={busyText || (speech.playing ? tr("speaking") : "")} question={activeCard} target={activeTarget} notices={events}
      settings={settings} composer={controls}
      conversation={<Conversation tr={tr} entries={entries} running={routing ? heard : ""} play={speech.say} />} />, outlet,
  );

  return (
    // BB's header is the top 48px and keeps "Maximize pane" and "Show right panel" in its right corner: stay below it.
    <div className="pointer-events-none fixed right-0 top-[max(3.5rem,calc(env(safe-area-inset-top)+0.5rem))] z-40 flex max-w-[calc(100vw-1.5rem)] flex-col items-end gap-2">
      <div ref={dock} data-tucked={tucked || undefined}
        className={"pr-[max(0.75rem,env(safe-area-inset-right))] transition-transform duration-300 ease-out motion-reduce:transition-none " +
          (tucked ? "translate-x-[calc(100%-0.625rem)]" : "translate-x-0")}>
        <Button size="icon" variant="outline"
          className={"pointer-events-auto relative size-11 rounded-full bg-popover shadow-md aria-expanded:bg-muted " +
            (tucked && (unread || replying) ? "border-amber-500" : "")}
          aria-expanded={open} aria-controls={open ? "jarvis-voice-quick-panel" : undefined}
          aria-label={open ? tr("collapseJarvis") : replying || unread ? tr("openJarvisUnread") : tr("openJarvis")}
          onFocus={(event) => setKeyboardFocus(event.currentTarget.matches(":focus-visible"))}
          onBlur={() => setKeyboardFocus(false)}
          onClick={() => { setOpen(!open); setUnread(false); wake(); }}>
          <Icon name={capturing ? "Mic" : "AudioLines"} className="size-5" />
          {(unread || replying || capturing) && <span className={"absolute size-2.5 rounded-full border-2 border-popover bg-amber-500 " +
            (tucked ? "left-0 top-1/2 -translate-y-1/2" : "right-0.5 top-0.5")} />}
        </Button>
      </div>
      {open && <section id="jarvis-voice-quick-panel" aria-label="Jarvis Voice"
        className="pointer-events-auto mr-[max(0.75rem,env(safe-area-inset-right))] flex max-h-[calc(100dvh-8rem)] w-[25rem] max-w-full flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Icon name="AudioLines" className="size-5 shrink-0" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold">Jarvis Voice</h2>
              <p role="status" className="truncate text-xs text-muted-foreground">{busyText || (speech.playing ? tr("speaking") : "")}</p>
            </div>
          </div>
          <div className="flex gap-1">
            <Button variant="ghost" size="icon" aria-label={enabled ? tr("soundOff") : tr("soundOn")} onClick={toggleSound}>
              <Icon name={enabled ? "Volume2" : "VolumeX"} className="size-4" />
            </Button>
            <Button variant="ghost" size="icon" aria-label={tr("openJarvisPage")} onClick={() => {
              setOpen(false);
              setUnread(false);
              navigation.toPluginPanel("jarvis");
            }}><Icon name="Maximize2" className="size-4" /></Button>
            <Button variant="ghost" size="icon" aria-label={tr("closeJarvis")} onClick={() => setOpen(false)}>
              <Icon name="X" className="size-4" />
            </Button>
          </div>
        </header>
        <div className="min-h-0 space-y-3 overflow-y-auto px-3.5 py-3">
          {bound && activeTarget}
          {activeCard}
          {controls}
          <div role="status" className="space-y-1 text-sm empty:hidden">
            {keyStatus && !busyText && <p className="text-xs text-muted-foreground">{keyStatus}</p>}
            {heard && <p className="break-words text-xs text-muted-foreground">{heard}</p>}
            {message && message !== questionSpeech && <p className="whitespace-pre-line break-words">{message}</p>}
            {speech.status && <p className="text-xs text-muted-foreground">{speech.status}</p>}
          </div>
          {!!recentNotices.length && <details className="border-t border-border pt-2">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{tr("threadActivity")}</summary>
            <div className="mt-2">{events}</div>
          </details>}
        </div>
      </section>}
    </div>
  );
}

export default definePluginApp((app) => {
  // Command titles are registered once, before the server reports its language.
  const lang = cachedLang();
  app.slots.navPanel({ id: "jarvis", title: "Jarvis Voice", icon: "AudioLines", path: "jarvis", component: JarvisPage });
  app.slots.experimental_appOverlay({ id: "jarvis", component: Overlay });
  app.commands.register({
    id: "record-command",
    title: appText(lang, "paletteRecord"),
    run: () => { window.dispatchEvent(new Event(RECORD_COMMAND)); },
  });
  app.commands.register({ id: "open-panel", title: appText(lang, "palettePanel"), run: () => {
    window.dispatchEvent(new Event(PANEL_COMMAND));
  } });
});
