import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server";
import { speechParts } from "../speakable";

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
  assert.ok(long.every((part) => part.length <= 900));
  assert.equal(long.join(" ").split(/\s+/).length, 402);
});

async function fakeEdge(t: TestContext, fails = false) {
  const dataDir = await mkdtemp(join(tmpdir(), "jarvis-edge-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const bin = join(dataDir, "plugins", "jarvis-voice", "edge-runtime", "venv", "bin");
  await mkdir(bin, { recursive: true });
  const log = join(dataDir, "edge-args.txt");
  // Stands in for Python: records the voice, rate, language and text, then writes MP3 bytes to the output path.
  await writeFile(join(bin, "python"), `#!/bin/sh\n${fails ? "exit 1\n" : ""}echo "$4 $5 $7 $(cat)" >> ${JSON.stringify(log)}\nprintf 'ID3%048d' 0 > "$6"\n`);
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
    { audio: string; mime: string };
  assert.equal(result.mime, "audio/mpeg");
  assert.match(Buffer.from(result.audio, "base64").toString(), /^ID3/);
  await harness.behavior.callRpc("synthesize", { voice: "edge-svetlana", text: "Привет.", rate: 0.9 });
  assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"),
    ["en-US-AvaMultilingualNeural +10% en Hello there.", "ru-RU-SvetlanaNeural -10% ru Привет."]);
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
  await assert.rejects(harness.behavior.callRpc("synthesize", { voice: "edge-ava", text: "Hello there.", rate: 1 }), /Speech synthesis failed/);
  // The journal keeps the failure, so a silent switch to the system voice can be explained later.
  const journal = await harness.behavior.runCli(["journal"]);
  const rows = (journal.stdout ?? "").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { kind: string; provider?: string });
  assert.deepEqual(rows.map(({ kind, provider }) => ({ kind, provider })), [{ kind: "speech.provider-error", provider: "edge" }]);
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
