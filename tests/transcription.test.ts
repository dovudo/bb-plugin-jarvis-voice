import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTranscription, recognitionPrompt } from "../transcription";

test("BB voice runs first and a 502 falls back to the local transcript", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-stt-test-"));
  t.after(() => rm(directory, { recursive: true }));
  const audio = new File(["recorded audio"], "command.webm", { type: "audio/webm" });
  const stt = createTranscription(directory);
  assert.deepEqual(await stt.transcribe(audio, async () => ({ text: "bb" })), { text: "bb" });
  // Without the local runtime there is nothing to fall back to: the BB error is passed on.
  await assert.rejects(stt.transcribe(audio, async () => { throw new Error("HTTP 502: fetch failed"); }), /HTTP 502/);

  const python = join(directory, "venv", "bin", "python");
  await mkdir(join(directory, "venv", "bin"), { recursive: true });
  await mkdir(join(directory, "model"));
  await writeFile(join(directory, "model", "model.bin"), "model");
  // Stands in for Python: prints the forced language, the prompt and a fixed transcript.
  await writeFile(python, '#!/bin/sh\ncat >/dev/null\nprintf "%s\\n" "$5|$6|Check the status"\n', { mode: 0o700 });
  assert.deepEqual(await stt.transcribe(audio, async () => ({ text: "bb" })), { text: "bb" });
  let fallback = false;
  assert.deepEqual(await stt.transcribe(audio, async () => { throw new Error("HTTP 502: fetch failed"); },
    undefined, () => { fallback = true; }), { text: "||Check the status" });
  assert.equal(fallback, true);
  // The language of a command and the recognition hints reach the local recognizer.
  assert.deepEqual(await stt.transcribe(audio, async () => { throw new Error("HTTP 502: fetch failed"); },
    undefined, undefined, "en", recognitionPrompt("en", "Acme")), { text: `en|${recognitionPrompt("en", "Acme")}|Check the status` });
  await assert.rejects(stt.transcribe(audio, async () => { throw new Error("HTTP 400: invalid file"); }), /invalid file/);
});

test("the recognition prompt names the user's vocabulary in the language of the plugin", () => {
  const english = recognitionPrompt("en", "Acme, Widget");
  assert.equal(english, "A voice command to the Jarvis assistant in BB: thread, agent, project, issues, Acme, Widget.");
  assert.doesNotMatch(english, /[Ѐ-ӿ]/);
  assert.equal(recognitionPrompt("en", "  "), "A voice command to the Jarvis assistant in BB: thread, agent, project, issues.");

  const russian = recognitionPrompt("ru", "Acme,\n Widget");
  assert.equal(russian, "Разговор по-русски с голосовым ассистентом Jarvis в BB: тред, агент, проект, задачи, Acme, Widget.");
  // The second pass, after Russian speech came back as English, insists on the language and still names the vocabulary.
  const retry = recognitionPrompt("ru", "Acme, Widget", true);
  assert.match(retry, /^Это запись на русском языке\..*: Acme, Widget\. Русские слова пиши кириллицей/);
  assert.match(recognitionPrompt("ru", "", true), /английские названия\. Русские слова/);
  // A long vocabulary is cut so the prompt stays within what recognizers accept.
  assert.ok(recognitionPrompt("en", "Acme, ".repeat(200)).length < 500);
});
