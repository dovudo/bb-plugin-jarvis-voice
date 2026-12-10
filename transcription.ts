import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { Lang } from "./i18n";

const program = String.raw`
import io
import sys
from faster_whisper import WhisperModel

model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True)
segments, _ = model.transcribe(
    io.BytesIO(sys.stdin.buffer.read()),
    beam_size=3,
    vad_filter=True,
    language=(sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else None),
    initial_prompt=(sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None),
)
print(" ".join(segment.text.strip() for segment in segments if segment.text.strip()))
`;

export function createTranscription(directory: string) {
  const python = join(directory, "venv", "bin", "python");
  const model = join(directory, "model");
  const children = new Set<ReturnType<typeof execFile>>();

  async function localReady() {
    try {
      await Promise.all([access(python), access(join(model, "model.bin"))]);
      return true;
    } catch {
      return false;
    }
  }

  async function local(audio: File, signal?: AbortSignal, language = "", prompt = ""): Promise<{ text: string }> {
    const bytes = Buffer.from(await audio.arrayBuffer());
    return new Promise((resolve, reject) => {
      if (signal?.aborted || children.size >= 2) return reject(new Error("Local transcription is busy"));
      const child = execFile(python, ["-I", "-c", program, model, language, prompt], {
        timeout: 90_000, signal, maxBuffer: 128 * 1024, env: { ...process.env, HF_HUB_OFFLINE: "1" },
      }, (error, stdout) => {
        children.delete(child);
        if (error) reject(new Error("Local transcription failed"));
        else resolve({ text: stdout.trim() });
      });
      children.add(child);
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(bytes);
    });
  }

  async function transcribe(audio: File, runBb: () => Promise<{ text: string }>, signal?: AbortSignal, fallback?: (cause: unknown) => void,
                            language = "", prompt = "") {
    try {
      return await runBb();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      const transient = /(?:\b(?:408|429|5[0-9]{2})\b|fetch failed|network|timed?\s*out|timeout|aborted)/i.test(message);
      if (signal?.aborted || !transient || !await localReady()) throw cause;
      fallback?.(cause);
      return local(audio, signal, language, prompt);
    }
  }

  return { transcribe, local, localReady, dispose: () => { for (const child of children) child.kill(); } };
}

// BB's voice service cannot be told the language. It guesses, and sometimes guesses wrong: Russian speech comes back
// as an English retelling, a transliteration, or as Ukrainian. The default language of the plugin is the check:
// a transcript in another script (or with letters the language does not have) is recognized again.
// Names from the user's vocabulary and a few words that are the same in both languages do not count.
const shared = new Set(["jarvis", "bb", "ok", "okay"]);
export function looksForeign(text: string, lang: Lang, vocabulary = "") {
  const names = new Set(vocabulary.toLowerCase().match(/\p{L}+/gu) ?? []);
  const letters = (text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((word) => !names.has(word) && !shared.has(word)).join("");
  // Three letters or fewer say nothing: "да", "ok", a name cut short.
  if (letters.length < 4) return false;
  const cyrillic = letters.match(/[\u0400-\u04FF]/g)?.length ?? 0;
  if (lang === "ru") return cyrillic / letters.length < 0.1 || /[іїєґў]/.test(letters);
  const latin = letters.match(/[a-z]/g)?.length ?? 0;
  return latin / letters.length < 0.5;
}
// A long foreign transcript of a command is refused; a short one may be a name or a word the user did say.
export const FOREIGN_REFUSED_LETTERS = 25;

// Hints for the recognizer: the language and the words it tends to miss. vocabulary comes from the plugin setting
// "Vocabulary" (project and product names the user says often).
export function recognitionPrompt(lang: Lang, vocabulary: string, retry = false) {
  const names = vocabulary.replace(/\s+/g, " ").trim().slice(0, 400);
  if (lang === "ru") {
    return retry
      ? "Это запись на русском языке. Пользователь говорит по-русски, иногда вставляя английские названия" +
        (names ? `: ${names}` : "") + ". Русские слова пиши кириллицей, английские названия латиницей."
      : "Разговор по-русски с голосовым ассистентом Jarvis в BB: тред, агент, проект, задачи" + (names ? `, ${names}` : "") + ".";
  }
  return retry
    ? "This recording is in English. The user speaks English" + (names ? ` and names such as ${names}` : "") + ". Write it in English."
    : "A voice command to the Jarvis assistant in BB: thread, agent, project, issues" + (names ? `, ${names}` : "") + ".";
}
// About 30 seconds at the recorder's 32 kbps.
export const LOCAL_RETRY_BYTES = 130_000;
