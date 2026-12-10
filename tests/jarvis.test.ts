import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin, { isMicTest } from "../server";
import { serverText } from "../i18n";

const clientId = "6804a40d-4821-4a30-9cb4-a84e9c94f903";
const projectId = "proj_test";
const a = makeThreadResponse({ id: "thr_sample01", projectId, title: "Billing, part 1", status: "active" });
const b = makeThreadResponse({ id: "thr_sample02", projectId, title: "Billing, part 2", status: "active" });
const command = (text: string, extras: Record<string, unknown> = {}) => ({
  clientId, text, projectId, threadId: b.id, bound: null, ...extras,
});
// No test here may reach the real Claude Code CLI: Haiku either is this missing file or a script the test writes.
const noHaiku = join(tmpdir(), "jarvis-test-no-such-dir", "claude");

const question = {
  id: "question-A", status: "pending", payload: {
    kind: "user_question", questions: [{ id: "db", prompt: "Which database should we use?", required: true,
      multiSelect: false, allowFreeText: false, options: [{ label: "SQLite", value: "sqlite" }] }],
  },
};
const sync = { ...question, id: "question-B", payload: { ...question.payload, questions: [
  { ...question.payload.questions[0], id: "sync", prompt: "How should it sync?",
    options: [{ label: "Every hour", value: "hourly" }, { label: "Every night", value: "nightly" }] },
] } };

// An empty data directory: neither the speech runtime nor local Whisper is installed.
async function emptyDataDir(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "jarvis-data-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  return dataDir;
}

test("the journal preserves correlated events and conversations across reloads", async (t) => {
  // Without a Personal project the dispatcher thread cannot start, so the command is answered at once.
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", settings: { claudePath: noHaiku },
    sdk: { projects: { list: async () => [] }, threads: { get: async () => b } } });
  await plugin(bb);
  const attemptId = randomUUID();
  const event = { id: randomUUID(), at: Date.now(), phase: "shortcut.matched", attemptId, source: "f8", mode: "command" };
  const diagnostics = { clientId, events: [event] };
  await harness.behavior.callRpc("diagnostics", diagnostics);
  await harness.behavior.callRpc("command", command("Check the status", { attemptId }));
  const reloaded = (await harness.lifecycle.reload(plugin)).harness;
  t.after(() => reloaded.lifecycle.dispose());
  // The same client event delivered again after the reload is not written twice.
  await reloaded.behavior.callRpc("diagnostics", diagnostics);
  const page = await reloaded.behavior.runCli(["journal", "--attempt", attemptId, "--limit", "2"]);
  assert.equal(page.exitCode, 0);
  const rows = (page.stdout ?? "").split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(rows.map(({ kind }) => kind), ["shortcut.matched", "conversation.user"]);
  assert.equal(rows[1].text, "Check the status");
  const tail = await reloaded.behavior.runCli(["journal", "--attempt", attemptId, "--after", String(rows[1].seq)]);
  assert.equal(tail.exitCode, 0);
  const last = JSON.parse(tail.stdout ?? "");
  assert.deepEqual([last.kind, last.text], ["conversation.jarvis", serverText("en", "brainUnavailable")]);
});

test("an explicit free-text reply is preserved and the next numbered question remains active", async (t) => {
  const first = { ...question, payload: { ...question.payload, questions: [
    { ...question.payload.questions[0], allowFreeText: true,
      options: [{ label: "SQLite", value: "sqlite" }, { label: "PostgreSQL", value: "postgres" }] },
  ] } };
  const second = sync;
  let pending = [first];
  const submitted: unknown[] = [];
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", settings: { claudePath: noHaiku }, sdk: {
    threads: {
      get: async () => a,
      timeline: async () => ({ maxSeq: 12 }),
      interactions: {
        list: async () => pending,
        resolve: async (request: { interactionId: string }) => {
          submitted.push(structuredClone(request));
          pending = request.interactionId === first.id ? [second] : [];
          if (pending.length) await harness.behavior.emitThreadEvent("interaction.pending", { thread: a, interaction: second as never });
          return { status: "resolved" };
        },
      },
    },
  } });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const reply = (interactionId: string, text: string) =>
    harness.behavior.callRpc("command", command(text, { replyTo: { threadId: a.id, interactionId } }));

  const custom = "Use DuckDB and keep the files next to the project.";
  assert.deepEqual(await reply(first.id, custom), {
    text: "The answer was sent to the agent.", link: { id: a.id, title: a.title }, clearQuestion: true,
  });
  assert.deepEqual(submitted[0], { threadId: a.id, interactionId: first.id,
    resolution: { kind: "user_answer", answers: { db: { selected: [], freeText: custom } } } });
  const notices = await harness.behavior.callRpc("notices", { clientId }) as {
    pending: { key: string; text: string; question: { groups: { options: { label: string }[] }[] } }[],
  };
  assert.equal(notices.pending[0].key, second.id);
  assert.equal(notices.pending[0].text, "The agent in the thread “Billing, part 1” is waiting for an answer.\n\n" +
    "How should it sync?\nOption 1. Every hour.\nOption 2. Every night.\nSay the option number.");
  assert.deepEqual(notices.pending[0].question.groups[0].options, [{ label: "Every hour" }, { label: "Every night" }]);
  const stale = await reply(first.id, "Sent twice") as { text: string; link: { interactionId: string } };
  assert.equal(stale.link.interactionId, second.id);
  assert.match(stale.text, /^The previous question is closed\.\n\n/);
  const rejected = await reply(second.id, "Every five minutes") as { text: string };
  assert.match(rejected.text, /^The agent accepts only options from the list\. Say the number\./);
  const missing = await reply(second.id, "Option 7") as { text: string };
  assert.match(missing.text, /^No option has that number\. Say a number from the list\./);
  assert.equal(submitted.length, 1);
  await reply(second.id, "Option two");
  assert.deepEqual(submitted[1], { threadId: a.id, interactionId: second.id,
    resolution: { kind: "user_answer", answers: { sync: { selected: ["nightly"] } } } });
});

test("an option is picked by its number or ordinal in English and in Russian", async (t) => {
  for (const [language, said, sent] of [
    ["en", "option 2", "The answer was sent to the agent."],
    ["en", "Second.", "The answer was sent to the agent."],
    ["ru", "Вариант номер два", "Ответ отправлен агенту."],
  ]) {
    const submitted: unknown[] = [];
    const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", settings: { language, claudePath: noHaiku }, sdk: {
      threads: {
        get: async () => a,
        timeline: async () => ({ maxSeq: 12 }),
        interactions: {
          list: async () => [sync],
          resolve: async (request: { resolution: unknown }) => { submitted.push(structuredClone(request.resolution)); return { status: "resolved" }; },
        },
      },
    } });
    t.after(() => harness.lifecycle.dispose());
    await plugin(bb);
    const answered = await harness.behavior.callRpc("command", command(said, { replyTo: { threadId: a.id, interactionId: sync.id } })) as
      { text: string; clearQuestion?: boolean };
    assert.deepEqual([answered.text, answered.clearQuestion], [sent, true], said);
    assert.deepEqual(submitted, [{ kind: "user_answer", answers: { sync: { selected: ["nightly"] } } }], said);
  }
});

test("an answer announced as the user's own is sent as free text in English and in Russian", async (t) => {
  // Several options may be chosen here, so plain words would need Haiku to map them; the opening words say it is free text.
  const many = { ...sync, payload: { ...sync.payload, questions: [{ ...sync.payload.questions[0], multiSelect: true, allowFreeText: true }] } };
  const submitted: unknown[] = [];
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", settings: { claudePath: noHaiku }, sdk: {
    threads: {
      get: async () => a,
      timeline: async () => ({ maxSeq: 12 }),
      interactions: {
        list: async () => [many],
        resolve: async (request: { resolution: unknown }) => { submitted.push(structuredClone(request.resolution)); return { status: "resolved" }; },
      },
    },
  } });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const own = ["My own answer: sync on every save.", "Свой вариант: синхронизировать при каждом сохранении."];
  for (const said of own) {
    await harness.behavior.callRpc("command", command(said, { replyTo: { threadId: a.id, interactionId: many.id } }));
  }
  assert.deepEqual(submitted, own.map((freeText) => ({ kind: "user_answer", answers: { sync: { selected: [], freeText } } })));
});

test("after an answered question the thread's result is announced, with its \"In short\" paragraph when Haiku is unavailable", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "jarvis-test-"));
  t.after(() => rm(scratch, { recursive: true }));
  // Stands in for the Claude Code CLI: answers the summary request with a fixed retelling.
  const executable = join(scratch, "claude.mjs");
  await writeFile(executable, `#!/usr/bin/env node
let input = "";
for await (const chunk of process.stdin) input += chunk;
const data = JSON.parse(input);
const output = {text: data.source.includes("Nightly sync") && data.question === null ? "The result is ready." : "Unexpected request."};
process.stdout.write(JSON.stringify({is_error:false, structured_output:output}));
`);
  await chmod(executable, 0o700);
  const finalText = "**In short**\nNightly sync is set up.\n\n## Details\nThe job runs at two in the morning.";

  async function announced(claudePath: string) {
    let pending = true;
    const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", settings: { claudePath }, sdk: {
      threads: {
        get: async () => a,
        timeline: async () => ({ maxSeq: 12 }),
        events: { list: async (request: { limit?: string }) => [
          ...(Number(request.limit) > 100 ? (() => { throw new Error("Thread event limit cannot exceed 100"); })() : []),
          { seq: 5, type: "turn/completed", data: { status: "completed" }, scope: { kind: "turn", turnId: "before" } },
          { seq: 20, type: "turn/completed", data: { status: "completed" }, scope: { kind: "turn", turnId: "A" } },
        ] },
        interactions: {
          list: async () => pending ? [question] : [],
          resolve: async () => { pending = false; return { status: "resolved" }; },
        },
      },
    } });
    t.after(() => harness.lifecycle.dispose());
    await plugin(bb);
    await harness.behavior.callRpc("command", command("SQLite", { replyTo: { threadId: a.id, interactionId: question.id } }));
    assert.equal(harness.inspection.sdk.callsTo("threads.interactions.resolve").length, 1);
    await harness.behavior.emitThreadEvent("thread.idle", { thread: { ...a, status: "idle" }, lastAssistantText: finalText });
    // The watch is one-shot: a second idle event does not announce the same result again.
    await harness.behavior.emitThreadEvent("thread.idle", { thread: { ...a, status: "idle" }, lastAssistantText: finalText });
    const { items } = await harness.behavior.callRpc("notices", { clientId }) as { items: { id: string; kind: string; text: string }[] };
    return items.map(({ id, kind, text }) => ({ id, kind, text }));
  }

  assert.deepEqual(await announced(executable), [{ id: a.id, kind: "done", text: "Done: “Billing, part 1”. The result is ready." }]);
  assert.deepEqual(await announced(noHaiku), [{ id: a.id, kind: "done", text: "Done: “Billing, part 1”. Nightly sync is set up." }]);
});

test("a released key closes a microphone that opens after release", async () => {
  const { startCapture } = await import("../recording");
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousRecorder = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder");
  let attach!: (stream: MediaStream) => void;
  let stopped = 0;
  const results: (Blob | null)[] = [];
  Object.defineProperty(globalThis, "MediaRecorder", { configurable: true, value: class {} });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    mediaDevices: { getUserMedia: () => new Promise<MediaStream>((resolve) => { attach = resolve; }) },
  } });
  try {
    const stop = startCapture((clip) => results.push(clip), (cause) => assert.fail(String(cause)));
    stop();
    attach({ getTracks: () => [{ stop: () => stopped++ }] } as unknown as MediaStream);
    await Promise.resolve();
    assert.deepEqual(results, [null]);
    assert.equal(stopped, 1);
  } finally {
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
    if (previousRecorder) Object.defineProperty(globalThis, "MediaRecorder", previousRecorder);
    else Reflect.deleteProperty(globalThis, "MediaRecorder");
  }
});

test("the language is English by default and Russian on request, down to the microphone check", async (t) => {
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir: await emptyDataDir(t), settings: { claudePath: noHaiku } });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  // No voices: the speech runtime is not installed in this data directory.
  assert.deepEqual(await harness.behavior.callRpc("voice_options"), { voices: [], language: "en" });
  assert.deepEqual(await harness.behavior.callRpc("command", command("Test, one, two.")), { text: "I hear you." });

  const russian = createFakePluginHost({ pluginId: "jarvis-voice", dataDir: await emptyDataDir(t), settings: { language: "ru", claudePath: noHaiku } });
  t.after(() => russian.harness.lifecycle.dispose());
  await plugin(russian.bb);
  assert.deepEqual(await russian.harness.behavior.callRpc("voice_options"), { voices: [], language: "ru" });
  assert.deepEqual(await russian.harness.behavior.callRpc("command", command("Раз, два, три.")), { text: "Слышу тебя." });
  // The microphone check never reaches the dispatcher: nothing was asked of BB.
  assert.deepEqual([harness.inspection.sdk.calls, russian.harness.inspection.sdk.calls], [[], []]);
});

test("Russian speech that comes back as English is not routed", async (t) => {
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir: await emptyDataDir(t),
    settings: { language: "ru", vocabulary: "Acme, Widget" }, sdk: {
      system: { transcribeVoice: async () => ({ text: "Okay. Hello! I want to... So you were on my server. Thank you." }) },
    } });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const result = await harness.behavior.callRpc("transcribe", { audio: "A".repeat(200), mime: "audio/webm", mode: "command" }) as
    { text: string; error?: string };
  assert.equal(result.text, "");
  assert.match(result.error ?? "", /не по-русски/);
  // BB is asked twice: the second pass carries the longer prompt that insists on Russian. Both name the vocabulary.
  const prompts = harness.inspection.sdk.callsTo("system.transcribeVoice").map((args) => (args[0] as { prompt: string }).prompt);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0]!, /^Разговор по-русски.*Acme, Widget/);
  assert.match(prompts[1]!, /^Это запись на русском языке.*Acme, Widget/);
});

test("English speech is kept: commands in the default language and dictation in any", async (t) => {
  const said = "Check the payment integration and add retry tests for webhooks.";
  for (const [language, mode] of [["en", "command"], ["en", "dictation"], ["ru", "dictation"]] as const) {
    const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir: await emptyDataDir(t),
      settings: { language, vocabulary: "Acme, Widget" }, sdk: { system: { transcribeVoice: async () => ({ text: said }) } } });
    t.after(() => harness.lifecycle.dispose());
    await plugin(bb);
    assert.deepEqual(await harness.behavior.callRpc("transcribe", { audio: "A".repeat(200), mime: "audio/webm", mode }), { text: said },
      `${language} ${mode}`);
    // With Russian as the default language the recognizer is asked once more, in case it guessed the language wrong.
    // The dictation is kept as heard when the second pass agrees.
    assert.equal(harness.inspection.sdk.callsTo("system.transcribeVoice").length, language === "ru" ? 2 : 1);
    if (language === "en") {
      assert.match((harness.inspection.sdk.callsTo("system.transcribeVoice")[0]![0] as { prompt: string }).prompt, /^A voice command.*Acme, Widget/);
    }
  }
  const { looksForeign } = await import("../transcription");
  assert.equal(looksForeign(said, "ru"), true);
  assert.equal(looksForeign(said, "en"), false);
  assert.equal(looksForeign("Запусти агента в проекте Acme: fix webhook retries and add tests", "ru"), false);
  assert.equal(looksForeign("Посмотри задачи по Acme Billing и Widget", "ru"), false);
});

test("with English as the default, speech in another language is kept as the user said it", async (t) => {
  const said = "Найди тред про камеры и скажи, менял ли он пароль роутера.";
  for (const mode of ["command", "dictation"]) {
    const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir: await emptyDataDir(t),
      settings: { language: "en" }, sdk: { system: { transcribeVoice: async () => ({ text: said }) } } });
    t.after(() => harness.lifecycle.dispose());
    await plugin(bb);
    assert.deepEqual(await harness.behavior.callRpc("transcribe", { audio: "A".repeat(200), mime: "audio/webm", mode }), { text: said }, mode);
    assert.equal(harness.inspection.sdk.callsTo("system.transcribeVoice").length, 1);
  }
});

test("the default language decides what counts as a wrong guess of the recognizer", async () => {
  const { looksForeign } = await import("../transcription");
  // A short Russian phrase that came back translated or transliterated.
  assert.equal(looksForeign("Show it", "ru"), true);
  assert.equal(looksForeign("Pokazhi ego", "ru"), true);
  // Russian speech returned as Ukrainian: the script is right, the letters are not.
  assert.equal(looksForeign("Відкрий тред про камери", "ru"), true);
  assert.equal(looksForeign("Покажи его", "ru"), false);
  // Names from the vocabulary, short words and words shared by both languages are not a wrong guess.
  assert.equal(looksForeign("Acme Widget", "ru", "Acme, Widget"), false);
  assert.equal(looksForeign("Ok, Jarvis", "ru"), false);
  assert.equal(looksForeign("Да", "en"), false);
  // The same check for English as the default.
  assert.equal(looksForeign("Покажи его", "en"), true);
  assert.equal(looksForeign("Show it", "en"), false);
});

test("a short command that came back in the wrong language is recognized again", async (t) => {
  const heard = ["Show it", "Покажи его"];
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir: await emptyDataDir(t),
    settings: { language: "ru" }, sdk: { system: { transcribeVoice: async () => ({ text: heard.shift() ?? "" }) } } });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  assert.deepEqual(await harness.behavior.callRpc("transcribe", { audio: "A".repeat(200), mime: "audio/webm", mode: "command" }), { text: "Покажи его" });
  assert.match((harness.inspection.sdk.callsTo("system.transcribeVoice")[1]![0] as { prompt: string }).prompt, /^Это запись на русском языке/);
});

test("a short foreign phrase is kept as heard when the second pass agrees with the first", async (t) => {
  const { bb, harness } = createFakePluginHost({ pluginId: "jarvis-voice", dataDir: await emptyDataDir(t),
    settings: { language: "ru" }, sdk: { system: { transcribeVoice: async () => ({ text: "Deploy status" }) } } });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  assert.deepEqual(await harness.behavior.callRpc("transcribe", { audio: "A".repeat(200), mime: "audio/webm", mode: "command" }), { text: "Deploy status" });
  assert.equal(harness.inspection.sdk.callsTo("system.transcribeVoice").length, 2);
});

test("spoken text drops hashes, IDs, paths and markdown", async () => {
  const { forSpeech } = await import("../speakable");
  assert.equal(forSpeech("Committed to main (3ace126, 9e4504f), backup in `~/.config/app/settings.toml.bak`. " +
    "See [the pull request](https://example.com/pull/1) and @thread:thr_abc123."),
  "Committed to main, backup in. See the pull request and.");
  assert.equal(forSpeech("**Done**: 20 emails, 296 in 7 days, file /opt/projects/app/src/index.ts"), "Done: 20 emails, 296 in 7 days, file");
});

test("spoken text keeps dates and lists but drops UUIDs, long hashes and URL paths", async () => {
  const { forSpeech } = await import("../speakable");
  assert.equal(forSpeech("Deadline 15/12/2026, checked Web/Mobile/API, 1/2/3 stages in total"),
    "Deadline 15/12/2026, checked Web/Mobile/API, 1/2/3 stages in total");
  assert.equal(forSpeech("Repository example.com/org/repo, issue 550e8400-e29b-41d4-a716-446655440000."), "Repository example.com, issue.");
  assert.equal(forSpeech(`Hash ${"a1".repeat(32)} is ready`), "Hash is ready");
});

test("the spoken fallback uses the agent's \"In short\" or «Коротко» paragraph", async () => {
  const { shortParagraph } = await import("../server");
  assert.equal(shortParagraph("In short.\nYou have 26 issues. Start with the inbox.\n\nAs of December 8 there are 6 issues in the tracker"),
    "You have 26 issues. Start with the inbox.");
  assert.equal(shortParagraph("## In short\nEverything is ready.\n\n## Details"), "Everything is ready.");
  assert.equal(shortParagraph("**In short:** Everything is ready.\n\nDetails follow."), "Everything is ready.");
  assert.equal(shortParagraph("Коротко.\nНа тебе 26 задач. Начни с почты.\n\nНа 8 декабря в трекере 6 задач"), "На тебе 26 задач. Начни с почты.");
  assert.equal(shortParagraph("## Коротко\nВсё готово.\n\n## Подробности"), "Всё готово.");
  assert.equal(shortParagraph("No such section"), null);
});

test("a microphone check is a whole phrase; short answers and commands still reach the dispatcher", () => {
  for (const said of ["Testing, one, two.", "Can you hear me?", "Раз, два, три", "Проверка связи"]) assert.equal(isMicTest(said), true, said);
  for (const said of ["Two.", "Check", "Can you check?", "Hello", "Два", "Три"]) assert.equal(isMicTest(said), false, said);
});
