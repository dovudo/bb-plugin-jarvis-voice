import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server";
import { speechParts } from "../speakable";
import { createVoiceService } from "../voice-server";

test("the first speech part is the first sentence so playback starts early", () => {
  assert.deepEqual(speechParts("Done. I checked the thread, version 1.5 works! Is the agent waiting for an answer?"),
    ["Done.", "I checked the thread, version 1.5 works! Is the agent waiting for an answer?"]);
  assert.deepEqual(speechParts("Yes. Fine."), ["Yes.", "Fine."]);
  assert.deepEqual(speechParts("One phrase without a period"), ["One phrase without a period"]);
  // Line breaks between a question and its options are kept.
  assert.deepEqual(speechParts("Intro. Which database should we use?\nOption 1. SQLite.\nOption 2. PostgreSQL"),
    ["Intro.", "Which database should we use?\nOption 1. SQLite.\nOption 2. PostgreSQL"]);
  const long = speechParts("First sentence. " + "word ".repeat(400));
  assert.equal(long[0], "First sentence.");
  assert.ok(long.every((part) => part.length <= 300));
  assert.equal(long.join(" ").split(/\s+/).length, 402);
});

test("later parts stay one or two sentences long, because Microsoft synthesizes at about the speed of speech", () => {
  const sentence = "The agent finished the camera task and left a detailed report about every device it touched.";
  const parts = speechParts(["Done.", sentence, sentence, "Short one.", "Another short one.", sentence].join(" "));
  // Two long sentences do not share a part; short ones join their neighbor while the part stays under 160 characters.
  assert.deepEqual(parts, ["Done.", sentence, sentence + " Short one. Another short one.", sentence]);
  assert.ok(parts.every((part) => part.length <= 160));
});

// script, when given, replaces the default behavior of the stand-in for Python.
async function fakeEdge(t: TestContext, fails = false, script = "") {
  const dataDir = await mkdtemp(join(tmpdir(), "jarvis-edge-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const bin = join(dataDir, "plugins", "jarvis-voice", "edge-runtime", "venv", "bin");
  await mkdir(bin, { recursive: true });
  const log = join(dataDir, "edge-args.txt");
  // Stands in for Python: records the voice, rate, language and text, then writes MP3 bytes to the output path.
  await writeFile(join(bin, "python"), `#!/bin/sh\n${fails ? "exit 1\n" : ""}echo "$4 $5 $7 $(cat)" >> ${JSON.stringify(log)}\n${script}printf 'ID3%048d' 0 > "$6"\n`);
  await chmod(join(bin, "python"), 0o755);
  return { dataDir, log };
}

test("the Edge voices are offered when edge-tts is installed, and the chosen one returns MP3", async (t) => {
  const { dataDir, log } = await fakeEdge(t);
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  assert.deepEqual(await harness.behavior.callRpc("voice_options"),
    { voices: ["edge-ava", "edge-andrew", "edge-emma", "edge-svetlana", "edge-dmitry"], language: "en" });
  const result = await harness.behavior.callRpc("synthesize", { voice: "edge-ava", text: "Hello there.", rate: 1.1 }) as
    { audio: string; mime: string; voice: string };
  assert.equal(result.mime, "audio/mpeg");
  assert.equal(result.voice, "edge-ava");
  assert.match(Buffer.from(result.audio, "base64").toString(), /^ID3/);
  await harness.behavior.callRpc("synthesize", { voice: "edge-svetlana", text: "Привет.", rate: 0.9 });
  assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"),
    // The chosen voice comes first, then its stand-ins for the hours when Microsoft does not answer for it.
    ["en-US-AvaMultilingualNeural,en-US-EmmaMultilingualNeural,en-US-AndrewMultilingualNeural +10% en Hello there.",
      "ru-RU-SvetlanaNeural,en-US-AvaMultilingualNeural,en-US-EmmaMultilingualNeural -10% ru Привет."]);
  // The removed providers are not accepted as voices anymore.
  for (const voice of ["elevenlabs", "piper", "vosk"]) {
    await assert.rejects(harness.behavior.callRpc("synthesize", { voice, text: "Hello there.", rate: 1 }));
  }
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 2);
});

test("a synthesis failure is reported as an error, not answered with silence", async (t) => {
  const { dataDir } = await fakeEdge(t, true);
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  await assert.rejects(harness.behavior.callRpc("synthesize", { voice: "edge-ava", text: "Hello there.", rate: 1 }), /Speech synthesis failed \(error\)/);
  // A quick failure is tried once more. The journal keeps both runs, so a phrase spoken by the system voice can be
  // explained later.
  assert.deepEqual((await journalRows(harness)).map(({ kind, provider, attempt, code }) => ({ kind, provider, attempt, code })), [
    { kind: "speech.provider-error", provider: "edge", attempt: 1, code: "error" },
    { kind: "speech.provider-error", provider: "edge", attempt: 2, code: "error" },
  ]);
});

type Row = { kind: string; provider?: string; attempt?: number; code?: string; voice?: string; spokenBy?: string; connections?: number; failures?: string };
async function journalRows(harness: ReturnType<typeof createFakePluginHost>["harness"]) {
  const journal = await harness.behavior.runCli(["journal"]);
  return (journal.stdout ?? "").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Row);
}

test("a phrase that fails once is synthesized again instead of going to the system voice", async (t) => {
  // The first run breaks before it opens a connection; the second one succeeds. (A run that did open its connections
  // has made its own retries and is not repeated.)
  const { dataDir, log } = await fakeEdge(t, false, `if [ "$(wc -l < "$LOG")" -lt 2 ]; then
  echo '{"connections": 0, "failures": ["OSError"]}' >&2; exit 2; fi\n`.replace(/\$LOG/g, "$0.log"));
  await writeFile(join(dataDir, "plugins", "jarvis-voice", "edge-runtime", "venv", "bin", "python"),
    (await readFile(join(dataDir, "plugins", "jarvis-voice", "edge-runtime", "venv", "bin", "python"), "utf8")).replaceAll("$0.log", log));
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const result = await harness.behavior.callRpc("synthesize", { voice: "edge-svetlana", text: "Привет.", rate: 1 }) as { audio: string; voice: string };
  assert.match(Buffer.from(result.audio, "base64").toString(), /^ID3/);
  assert.equal(result.voice, "edge-svetlana");
  assert.deepEqual((await journalRows(harness)).map(({ kind, attempt, code, voice, spokenBy }) => ({ kind, attempt, code, voice, spokenBy })), [
    { kind: "speech.provider-error", attempt: 1, code: "OSError", voice: "edge-svetlana", spokenBy: undefined },
    { kind: "speech.synthesized", attempt: 2, code: undefined, voice: "edge-svetlana", spokenBy: "edge-svetlana" },
  ]);
});

test("a stand-in Microsoft voice is reported, and a repeated phrase is answered without a second synthesis", async (t) => {
  // The program says that the second voice in its list produced the audio.
  const { dataDir, log } = await fakeEdge(t, false, `echo '{"connections": 3, "failures": ["ConnectionClosedBeforeAudio"], "voice": 1}'\n`);
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const request = { voice: "edge-svetlana", text: "Привет.", rate: 1 };
  const [first, same] = await Promise.all([harness.behavior.callRpc("synthesize", request), harness.behavior.callRpc("synthesize", request)]) as
    { voice: string }[];
  const later = await harness.behavior.callRpc("synthesize", request) as { voice: string };
  assert.deepEqual([first?.voice, same?.voice, later.voice], ["edge-ava", "edge-ava", "edge-ava"]);
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 1);
  // For the next minutes the stand-in is asked first, so one reply is not spoken by two voices in turn.
  await harness.behavior.callRpc("synthesize", { ...request, text: "Пока." });
  assert.equal((await readFile(log, "utf8")).trim().split("\n")[1],
    "en-US-AvaMultilingualNeural,en-US-EmmaMultilingualNeural,ru-RU-SvetlanaNeural +0% ru Пока.");
  assert.deepEqual((await journalRows(harness)).map(({ kind, voice, spokenBy, connections, failures }) => ({ kind, voice, spokenBy, connections, failures })),
    [{ kind: "speech.synthesized", voice: "edge-svetlana", spokenBy: "edge-ava", connections: 3, failures: "ConnectionClosedBeforeAudio" },
      // The fake program again names the second voice of its list, which is now Emma.
      { kind: "speech.synthesized", voice: "edge-svetlana", spokenBy: "edge-emma", connections: 3, failures: "ConnectionClosedBeforeAudio" }]);
});

// The real synthesis program, run by the real Python against a stand-in for the edge_tts library. chosen is how
// Microsoft behaves for the chosen voice; the stand-in voices always answer.
async function realProgram(t: TestContext, chosen: "ok" | "closed" | "stall" | "late-stall" | "down") {
  const dataDir = await mkdtemp(join(tmpdir(), "jarvis-edge-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const bin = join(dataDir, "plugins", "jarvis-voice", "edge-runtime", "venv", "bin");
  const library = join(dataDir, "stub", "edge_tts");
  await mkdir(bin, { recursive: true });
  await mkdir(library, { recursive: true });
  await writeFile(join(library, "__init__.py"), `
import asyncio, os

class ConnectionClosedBeforeAudio(Exception):
    pass

class Communicate:
    def __init__(self, text, voice, rate="+0%", max_retries=2):
        assert max_retries == 0
        self.voice = voice

    async def stream(self):
        mode = os.environ["JARVIS_TEST_CHOSEN"]
        if mode == "down" or (mode == "closed" and self.voice.startswith("ru-RU")):
            await asyncio.sleep(0.02)
            raise ConnectionClosedBeforeAudio()
        await asyncio.sleep(0.05)
        yield {"type": "audio", "data": b"ID3" + self.voice.encode()}
        if mode == "stall" and self.voice.startswith("ru-RU"):
            await asyncio.sleep(60)
        if mode == "late-stall" and self.voice.startswith("ru-RU"):
            # Audio flows for longer than the silence budget, then the stream hangs.
            for _ in range(18):
                await asyncio.sleep(0.2)
                yield {"type": "audio", "data": bytes(8)}
            await asyncio.sleep(60)
        yield {"type": "SentenceBoundary"}
        yield {"type": "audio", "data": bytes(60)}
`);
  // Drops the isolation flag so the stand-in library is found, and shortens the waits: three seconds of silence,
  // 0.3 seconds for a stalled stream.
  await writeFile(join(bin, "python"), `#!/bin/sh\nshift\nexport PYTHONPATH=${JSON.stringify(join(dataDir, "stub"))} JARVIS_TEST_CHOSEN=${chosen}\n` +
    `exec python3 "$1" "$2" "$3" "$4" "$5" "$6" 3 0.3\n`);
  await chmod(join(bin, "python"), 0o755);
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const began = Date.now();
  const result = await harness.behavior.callRpc("synthesize", { voice: "edge-svetlana", text: "Привет, BB.", rate: 1 })
    .then((value) => value as { audio: string; voice: string }, (error: Error) => error);
  return { result, elapsedMs: Date.now() - began, rows: await journalRows(harness) };
}
const spoke = (result: { audio: string; voice: string } | Error) => result instanceof Error ? result.message
  : `${result.voice} ${Buffer.from(result.audio, "base64").subarray(0, 40).toString().replace(/\0+$/, "")}`;
const hasPython = spawnSync("python3", ["-c", "import asyncio"]).status === 0;

test("the synthesis program: a healthy voice answers through one connection", { skip: !hasPython }, async (t) => {
  const { result, rows } = await realProgram(t, "ok");
  assert.equal(spoke(result), "edge-svetlana ID3ru-RU-SvetlanaNeural");
  assert.deepEqual(rows.map(({ kind, spokenBy, connections, failures }) => ({ kind, spokenBy, connections, failures })),
    [{ kind: "speech.synthesized", spokenBy: "edge-svetlana", connections: 1, failures: "" }]);
});

test("the synthesis program: when Microsoft closes the chosen voice's connections, a stand-in voice speaks", { skip: !hasPython }, async (t) => {
  const { result, rows, elapsedMs } = await realProgram(t, "closed");
  assert.equal(spoke(result), "edge-ava ID3en-US-AvaMultilingualNeural");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.spokenBy, "edge-ava");
  assert.match(rows[0]!.failures ?? "", /^ConnectionClosedBeforeAudio/);
  // The stand-in is asked as soon as the chosen voice fails, not at its planned time.
  assert.ok(elapsedMs < 2500, `took ${elapsedMs} ms`);
});

test("the synthesis program: a stream that starts and then stalls does not block the stand-in", { skip: !hasPython }, async (t) => {
  const { result, rows, elapsedMs } = await realProgram(t, "stall");
  assert.equal(spoke(result), "edge-ava ID3en-US-AvaMultilingualNeural");
  assert.match(rows[0]!.failures ?? "", /^Stalled/);
  assert.ok(elapsedMs < 4000, `took ${elapsedMs} ms`);
});

test("the synthesis program: a stream lost after a long run of audio still leaves time for the stand-in", { skip: !hasPython }, async (t) => {
  const { result, rows } = await realProgram(t, "late-stall");
  assert.equal(spoke(result), "edge-ava ID3en-US-AvaMultilingualNeural");
  assert.match(rows[0]!.failures ?? "", /^Stalled/);
});

test("the synthesis program: when every connection fails at once it gives up in seconds, and is not run again", { skip: !hasPython }, async (t) => {
  const { result, rows, elapsedMs } = await realProgram(t, "down");
  assert.equal(spoke(result), "Speech synthesis failed (ConnectionClosedBeforeAudio)");
  assert.deepEqual(rows.map(({ kind, attempt, code, connections }) => ({ kind, attempt, code, connections })),
    [{ kind: "speech.provider-error", attempt: 1, code: "ConnectionClosedBeforeAudio", connections: 8 }]);
  assert.ok(elapsedMs < 6000, `took ${elapsedMs} ms`);
});

test("an abandoned synthesis is not joined by the next request, and nothing runs after the service stops", async (t) => {
  // The first run is slow, so it can be abandoned while it works.
  const { dataDir, log } = await fakeEdge(t, false, `[ "$(wc -l < "$0.log")" -lt 2 ] && sleep 2\n`);
  const python = join(dataDir, "plugins", "jarvis-voice", "edge-runtime", "venv", "bin", "python");
  await writeFile(python, (await readFile(python, "utf8")).replaceAll("$0.log", log));
  const rows: { ok: boolean; code?: string }[] = [];
  const service = createVoiceService(join(dataDir, "plugins", "jarvis-voice", "edge-runtime"), (row) => rows.push(row));
  const leaving = new AbortController();
  const abandoned = service.synthesize("edge-ava", "Hello there.", 1, leaving.signal);
  // The fake program logs a line as it starts.
  const started = async (runs: number) => {
    for (let waited = 0; waited < 5000; waited += 50) {
      if ((await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).length >= runs) return;
      await new Promise((wait) => setTimeout(wait, 50));
    }
    assert.fail(`run ${runs} did not start`);
  };
  await started(1);
  leaving.abort();
  await assert.rejects(abandoned, /aborted/);
  // The same phrase right away gets its own run instead of the one that is being stopped.
  const again = await service.synthesize("edge-ava", "Hello there.", 1);
  assert.match(Buffer.from(again.audio, "base64").toString(), /^ID3/);
  // An abandoned run is not a failure of Microsoft and is not reported as one.
  assert.deepEqual(rows.map(({ ok, code }) => ({ ok, code })), [{ ok: true, code: undefined }]);

  // Stopping the service ends a run in progress without starting it again.
  await writeFile(python, (await readFile(python, "utf8")).replace("-lt 2", "-lt 99"));
  const running = service.synthesize("edge-ava", "Another phrase.", 1);
  await started(3);
  service.dispose();
  await assert.rejects(running, /aborted/);
  await new Promise((wait) => setTimeout(wait, 600));
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 3);
  await assert.rejects(service.synthesize("edge-ava", "One more.", 1), /aborted/);
});

test("without the edge-tts runtime no voice is offered and synthesis is refused", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "jarvis-edge-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  assert.deepEqual(await harness.behavior.callRpc("voice_options"), { voices: [], language: "en" });
  await assert.rejects(harness.behavior.callRpc("synthesize", { voice: "edge-ava", text: "Hello there.", rate: 1 }), /not installed/);
});
