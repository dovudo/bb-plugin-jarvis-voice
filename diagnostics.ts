import { z } from "zod";
import { edgeVoiceIds } from "./voice-options";

export const clientDiagnostic = z.object({
  id: z.uuid(),
  at: z.number().int().nonnegative(),
  attemptId: z.uuid().optional(),
  phase: z.enum([
    "client.ready", "shortcut.matched", "shortcut.released", "shortcut.cancelled",
    "shortcut.assignment-started", "shortcut.assigned", "shortcut.reset",
    "microphone.requested", "microphone.ready", "microphone.failed",
    "recording.stopped", "recording.discarded", "recording.blocked",
    "transcription.sent", "transcription.received", "transcription.failed", "transcription.retry",
    "dictation.inserted", "command.sent", "command.received", "command.failed",
    "speech.requested", "speech.started", "speech.part", "speech.finished", "speech.failed", "speech.skipped", "speech.deferred",
    "speech.fallback",
  ]),
  source: z.enum(["grave", "f8", "ctrl-alt-j", "custom", "toggle-key", "palette", "button", "typed"]).optional(),
  mode: z.enum(["dictation", "command"]).optional(),
  code: z.string().regex(/^[a-zA-Z0-9-]{1,32}$/).optional(),
  bytes: z.number().int().nonnegative().optional(),
  elapsedMs: z.number().int().nonnegative().optional(),
  voice: z.enum([...edgeVoiceIds, "system"]).optional(),
  // Which part of a spoken reply the event is about, from zero.
  part: z.number().int().min(0).max(999).optional(),
});

type Diagnostic = z.infer<typeof clientDiagnostic>;
export type DiagnosticDetails = Omit<Diagnostic, "id" | "at" | "phase">;
export type DiagnosticPhase = Diagnostic["phase"];
export type InputSource = NonNullable<Diagnostic["source"]>;
export type Trace = (phase: DiagnosticPhase, details?: DiagnosticDetails) => void;

const domErrors = new Set([
  "AbortError", "NotAllowedError", "NotFoundError", "NotReadableError",
  "NotSupportedError", "OverconstrainedError", "SecurityError", "TimeoutError",
]);

export function diagnosticCode(cause: unknown): string {
  if (!(cause instanceof Error)) return "unknown";
  if (domErrors.has(cause.name)) return cause.name;
  const status = /\bHTTP\s+(\d{3})\b/i.exec(cause.message)?.[1];
  if (status) return "http-" + status;
  if (/fetch failed|network|failed to fetch/i.test(cause.message)) return "network";
  return "error";
}
