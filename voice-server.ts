import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { edgeVoiceIds, edgeVoices, standIns, type EdgeVoice } from "./voice-options";

// Microsoft Edge neural voices through the edge-tts library (no API key). The text is sent to Microsoft.
//
// The free endpoint has bad hours: it accepts a request and then closes the connection with no audio, more often for
// some voices than for others, and the first audio of a sentence can take many seconds. One bad connection must not
// decide the voice of a phrase, so the program works like this:
// - It asks the chosen voice. A connection that fails is replaced at once (four in all), and a second one is opened
//   when the first is still silent after 2.5 seconds.
// - When the chosen voice has failed once or stayed silent for 3.5 seconds, it also asks the first stand-in voice,
//   and after 8 seconds of silence the second one.
// - The first complete audio wins. A stand-in that finishes while the chosen voice is already sending audio waits
//   for it, so the voice changes only when it has to.
// - A connection that sends some audio and then goes quiet is given up after six seconds, and the others are asked.
// On a healthy service the first connection answers in under a second and nothing else is opened.
// The first voice in the list is the chosen one, except for five minutes after a stand-in had to speak (see below).
const edgeProgram = String.raw`
import asyncio
import json
import re
import sys
import time
import edge_tts

voices, rate, output, lang, budget, stall = sys.argv[1:]
voices = voices.split(",")
budget = float(budget)
stall = float(stall)
text = sys.stdin.read()
if lang == "ru":
    # Russian voices spell Latin names letter by letter.
    text = re.sub(r"\bBB\b", "би-би", text)
    text = re.sub(r"\bJarvis\b", "Джарвис", text)
text = " ".join(text.split())
LIMIT = [4] + [2] * (len(voices) - 1)
HOLD = 4.0
# With nothing in flight the next connection is not left waiting for its planned time.
IDLE_GAP = 0.5

class Stalled(Exception):
    pass

def code(error):
    status = getattr(error, "status", None)
    if isinstance(status, int):
        return "http-%d" % status
    return re.sub(r"[^a-zA-Z0-9-]", "", type(error).__name__)[:32] or "error"

async def fetch(voice, heard):
    data = bytearray()
    # The library's own retries wait between attempts; this program replaces a failed connection itself.
    stream = edge_tts.Communicate(text, voice, rate=rate, max_retries=0).stream().__aiter__()
    while True:
        try:
            # Once audio flows, a long pause means the connection has stalled: give it up so another can be asked.
            chunk = await (asyncio.wait_for(stream.__anext__(), stall) if heard else stream.__anext__())
        except StopAsyncIteration:
            break
        except asyncio.TimeoutError:
            if heard:
                raise Stalled()
            raise
        if chunk["type"] == "audio":
            heard.append(True)
            data += chunk["data"]
    if not data:
        raise RuntimeError("no audio")
    return bytes(data)

async def main(stats, box):
    began = time.monotonic()
    plan = [(0.0, 0), (2.5, 0)] + [(when, index) for when, index in ((3.5, 1), (8.0, 2)) if index < len(voices)]
    opened = [0] * len(voices)
    tasks = {}
    # The budget limits silence: it starts again when a connection that was sending audio is lost.
    silent_since = 0.0
    try:
        while True:
            now = time.monotonic() - began
            sounding = any(heard for _, heard in tasks.values())
            if sounding:
                silent_since = now
            else:
                plan[:] = [(when, index) for when, index in plan if opened[index] < LIMIT[index]]
                if not tasks and plan:
                    soonest = min(plan)
                    if soonest[0] > now + IDLE_GAP:
                        plan.remove(soonest)
                        plan.append((now + IDLE_GAP, soonest[1]))
                for entry in [entry for entry in plan if entry[0] <= now]:
                    plan.remove(entry)
                    index = entry[1]
                    if opened[index] < LIMIT[index]:
                        heard = []
                        tasks[asyncio.ensure_future(fetch(voices[index], heard))] = (index, heard)
                        opened[index] += 1
                        stats["connections"] += 1
            chosen_sounding = any(index == 0 and heard for index, heard in tasks.values())
            held = box.get("held")
            if held and (not chosen_sounding or now >= held[2]):
                return held[:2]
            if not tasks and not plan:
                return None
            if sounding:
                wait = max(0.05, held[2] - now) if held else None
            elif now - silent_since >= budget:
                stats["failures"].append("slow-start")
                return None
            else:
                wait = max(0.05, min([silent_since + budget] + [when for when, _ in plan]) - now)
            if not tasks:
                await asyncio.sleep(wait)
                continue
            done, _ = await asyncio.wait(tasks, timeout=wait, return_when=asyncio.FIRST_COMPLETED)
            now = time.monotonic() - began
            for task in done:
                index, heard = tasks.pop(task)
                if heard:
                    # The stream was alive until now: the silence it leaves starts here.
                    silent_since = now
                if task.exception() is None:
                    if index == 0:
                        return index, task.result()
                    if not box.get("held"):
                        box["held"] = (index, task.result(), now + HOLD)
                    continue
                stats["failures"].append(code(task.exception()))
                # A replacement follows at once the first time and a little later after each further failure.
                plan.append((now + 0.25 * (opened[index] - 1), index))
                if index == 0:
                    # The chosen voice is in trouble: ask the first stand-in now instead of later.
                    plan[:] = [(min(when, now), other) if other == 1 else (when, other) for when, other in plan]
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

async def run(stats):
    box = {}
    try:
        return await asyncio.wait_for(main(stats, box), budget + 10 + len(text) * 0.1)
    except asyncio.TimeoutError:
        # Audio from a stand-in that was waiting for the chosen voice is still good.
        if box.get("held"):
            return box["held"][:2]
        stats["failures"].append("timeout")
        return None

stats = {"connections": 0, "failures": []}
result = asyncio.run(run(stats))
if result is None:
    print(json.dumps(stats), file=sys.stderr)
    sys.exit(2)
stats["voice"] = result[0]
with open(output, "wb") as file:
    file.write(result[1])
print(json.dumps(stats))
`;

// How long the program accepts silence from every connection before it gives up.
const FIRST_AUDIO_SECONDS = 24;
// A connection that was sending audio and then paused this long has stalled.
const STALL_SECONDS = 6;
// A run that ended this quickly without opening its connections (the process did not start, the runtime broke) is
// worth one more at once. A run that did open them has made its own retries, and the listener has waited long enough.
const QUICK_FAILURE_MS = 8000;
const CACHE_BYTES = 4_000_000;
// After a stand-in had to speak, it is asked first for this long, so one reply is not spoken by two voices in turn.
// Then the chosen voice is tried again.
const STAND_IN_MS = 5 * 60_000;

export class SynthesisError extends Error {
  constructor(readonly code: string, readonly connections = 0, readonly failures: string[] = []) {
    super(`Speech synthesis failed (${code})`);
  }
}

// One row per run of the program, for the journal: it shows which voice produced each phrase and why one did not.
export type SynthesisReport = {
  voice: EdgeVoice; ok: boolean; attempt: number; elapsedMs: number; chars: number;
  bytes?: number; code?: string; connections?: number; failures?: string;
  // The voice that produced the audio: the chosen one, or a stand-in when Microsoft did not answer for it.
  spokenBy?: EdgeVoice;
};

function runStats(output: string) {
  try {
    const stats = JSON.parse(output.trim().split("\n").at(-1) ?? "") as { connections?: unknown; failures?: unknown; voice?: unknown };
    return {
      voice: typeof stats.voice === "number" ? stats.voice : 0,
      connections: typeof stats.connections === "number" ? stats.connections : 0,
      failures: Array.isArray(stats.failures) ? stats.failures.filter((item): item is string => /^[a-zA-Z0-9-]{1,32}$/.test(String(item))) : [],
    };
  } catch {
    return { voice: 0, connections: 0, failures: [] };
  }
}

export function createVoiceService(directory: string, report: (row: SynthesisReport) => void = () => undefined) {
  const python = join(directory, "venv", "bin", "python");
  const children = new Set<ReturnType<typeof execFile>>();
  // Audio that is ready, newest last. A client that asks again (its request was lost, the same phrase is replayed)
  // gets it at once instead of waiting for Microsoft a second time.
  type Speech = { audio: string; voice: EdgeVoice };
  const ready = new Map<string, Speech>();
  const jobs = new Map<string, { result: Promise<Speech>; stop: AbortController; waiters: number }>();
  let running = 0;
  let disposed = false;
  const waiting: (() => void)[] = [];
  // Chosen voices that Microsoft is not answering for right now, with the time until which a stand-in goes first.
  const troubled = new Map<EdgeVoice, number>();

  // Every voice is available once the edge-tts runtime is installed; none before that.
  async function voices(): Promise<EdgeVoice[]> {
    try {
      await access(python);
      return [...edgeVoiceIds];
    } catch {
      return [];
    }
  }

  // At most three programs run at once; further requests wait for their turn instead of failing.
  async function inTurn<T>(work: () => Promise<T>) {
    if (running >= 3) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }

  async function once(voice: EdgeVoice, text: string, percent: number, signal: AbortSignal) {
    const scratch = await mkdtemp(join(tmpdir(), "jarvis-speech-"));
    const output = join(scratch, "speech.mp3");
    const asked = (troubled.get(voice) ?? 0) > Date.now() ? [...standIns[voice], voice] : [voice, ...standIns[voice]];
    const args = ["-I", "-c", edgeProgram, asked.map((id) => edgeVoices[id].voice).join(","), `${percent < 0 ? "" : "+"}${percent}%`,
      output, edgeVoices[voice].lang, String(FIRST_AUDIO_SECONDS), String(STALL_SECONDS)];
    try {
      const stats = await new Promise<ReturnType<typeof runStats>>((resolve, reject) => {
        const timeout = (FIRST_AUDIO_SECONDS + 20) * 1000 + text.length * 120;
        const child = execFile(python, args, { timeout, signal, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
          children.delete(child);
          if (!error) return resolve(runStats(String(stdout)));
          const { connections, failures } = runStats(String(stderr));
          reject(new SynthesisError(error.name === "AbortError" ? "aborted" : error.killed ? "timeout" : failures.at(-1) ?? "error",
            connections, failures));
        });
        children.add(child);
        child.stdin?.on("error", () => undefined);
        child.stdin?.end(text);
      });
      const audio = await readFile(output);
      if (audio.length < 48 || audio.length > 3_500_000) throw new SynthesisError("invalid-audio", stats.connections, stats.failures);
      const spokenBy = asked[stats.voice] ?? voice;
      if (asked[0] === voice && spokenBy !== voice) troubled.set(voice, Date.now() + STAND_IN_MS);
      return { audio, spokenBy, connections: stats.connections, failures: stats.failures };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  async function produce(key: string, voice: EdgeVoice, text: string, percent: number, signal: AbortSignal) {
    if (!(await voices()).length) throw new Error("The edge-tts runtime is not installed on the BB server");
    return inTurn(async () => {
      for (let attempt = 1; ; attempt++) {
        const began = Date.now();
        const row = { voice, attempt, chars: text.length };
        try {
          if (signal.aborted) throw new SynthesisError("aborted");
          const { audio, spokenBy, connections, failures } = await once(voice, text, percent, signal);
          report({ ...row, ok: true, elapsedMs: Date.now() - began, bytes: audio.length, spokenBy, connections, failures: failures.join(",") });
          const speech = { audio: audio.toString("base64"), voice: spokenBy };
          ready.set(key, speech);
          let size = 0;
          for (const value of ready.values()) size += value.audio.length;
          for (const [oldest, value] of ready) {
            if (size <= CACHE_BYTES || oldest === key) break;
            ready.delete(oldest);
            size -= value.audio.length;
          }
          return speech;
        } catch (cause) {
          const elapsedMs = Date.now() - began;
          const failure = cause instanceof SynthesisError ? cause : new SynthesisError("error");
          if (signal.aborted) throw new SynthesisError("aborted");
          report({ ...row, ok: false, elapsedMs, code: failure.code, connections: failure.connections, failures: failure.failures.join(",") });
          if (attempt >= 2 || elapsedMs > QUICK_FAILURE_MS || failure.connections > 1) throw failure;
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
    });
  }

  async function synthesize(voice: EdgeVoice, text: string, rate: number, signal?: AbortSignal) {
    if (disposed) throw new SynthesisError("aborted");
    const percent = Math.round((rate - 1) * 100);
    const key = JSON.stringify([voice, percent, text]);
    const cached = ready.get(key);
    if (cached) {
      ready.delete(key);
      ready.set(key, cached);
      return { ...cached, mime: "audio/mpeg" as const };
    }
    // Requests for the same phrase share one synthesis. It is stopped only when nobody waits for it anymore.
    let job = jobs.get(key);
    if (!job) {
      const stop = new AbortController();
      const created = { result: produce(key, voice, text, percent, stop.signal), stop, waiters: 0 };
      void created.result.catch(() => undefined).finally(() => { if (jobs.get(key) === created) jobs.delete(key); });
      jobs.set(key, created);
      job = created;
    }
    const shared = job;
    shared.waiters++;
    const speech = await new Promise<Speech>((resolve, reject) => {
      const leave = () => {
        if (--shared.waiters === 0) {
          shared.stop.abort();
          // The next request for this phrase starts its own synthesis instead of joining one that is being stopped.
          if (jobs.get(key) === shared) jobs.delete(key);
        }
        reject(new SynthesisError("aborted"));
      };
      if (signal?.aborted) return leave();
      signal?.addEventListener("abort", leave, { once: true });
      shared.result.then(resolve, reject).finally(() => signal?.removeEventListener("abort", leave));
    });
    return { ...speech, mime: "audio/mpeg" as const };
  }

  // Stopping aborts every synthesis through its own signal, so a killed program is not taken for a failure and run again.
  function dispose() {
    disposed = true;
    for (const job of jobs.values()) job.stop.abort();
    jobs.clear();
    for (const child of children) child.kill();
  }

  return { voices, synthesize, dispose };
}
