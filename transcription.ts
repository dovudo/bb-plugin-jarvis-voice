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

// BB's voice service cannot be told the language, and sometimes returns Russian speech as an English retelling.
// Only checked when the plugin language is Russian.
export function looksForeign(text: string) {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const cyrillic = text.match(/[\u0400-\u04FF]/g)?.length ?? 0;
  return letters >= 25 && cyrillic / letters < 0.1;
}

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
  return "A voice command to the Jarvis assistant in BB: thread, agent, project, issues" + (names ? `, ${names}` : "") + ".";
}
// About 30 seconds at the recorder's 32 kbps.
export const LOCAL_RETRY_BYTES = 130_000;
