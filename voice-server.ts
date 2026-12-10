import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { edgeVoiceIds, edgeVoices, type EdgeVoice } from "./voice-options";

// Microsoft Edge neural voices through the edge-tts library (no API key). The text is sent to Microsoft.
const edgeProgram = String.raw`
import asyncio
import re
import sys
import edge_tts

voice, rate, output, lang = sys.argv[1:]
text = sys.stdin.read()
if lang == "ru":
    # Russian voices spell Latin names letter by letter.
    text = re.sub(r"\bBB\b", "би-би", text)
    text = re.sub(r"\bJarvis\b", "Джарвис", text)
text = " ".join(text.split())

async def main():
    with open(output, "wb") as audio:
        async for chunk in edge_tts.Communicate(text, voice, rate=rate).stream():
            if chunk["type"] == "audio":
                audio.write(chunk["data"])

asyncio.run(main())
`;

export function createVoiceService(directory: string) {
  const python = join(directory, "venv", "bin", "python");
  const active = new Set<ReturnType<typeof execFile>>();

  // Every voice is available once the edge-tts runtime is installed; none before that.
  async function voices(): Promise<EdgeVoice[]> {
    try {
      await access(python);
      return [...edgeVoiceIds];
    } catch {
      return [];
    }
  }

  async function synthesize(voice: EdgeVoice, text: string, rate: number, signal?: AbortSignal) {
    if (active.size >= 3) throw new Error("Speech synthesis is busy");
    if (!(await voices()).length) throw new Error("The edge-tts runtime is not installed on the BB server");
    const scratch = await mkdtemp(join(tmpdir(), "jarvis-speech-"));
    const output = join(scratch, "speech.mp3");
    const percent = Math.round((rate - 1) * 100);
    const args = ["-I", "-c", edgeProgram, edgeVoices[voice].voice, `${percent < 0 ? "" : "+"}${percent}%`, output, edgeVoices[voice].lang];
    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted || active.size >= 3) return reject(new Error("Speech synthesis is unavailable"));
        const child = execFile(python, args, { timeout: 10_000, signal, maxBuffer: 64 * 1024 }, (error) => {
          active.delete(child);
          if (error) reject(new Error("Speech synthesis failed"));
          else resolve();
        });
        active.add(child);
        child.stdin?.on("error", () => undefined);
        child.stdin?.end(text);
      });
      const audio = await readFile(output);
      if (audio.length < 48 || audio.length > 3_500_000) throw new Error("Speech synthesis returned invalid audio");
      return { audio: audio.toString("base64"), mime: "audio/mpeg" as const };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  return { voices, synthesize, dispose: () => { for (const child of active) child.kill(); } };
}
