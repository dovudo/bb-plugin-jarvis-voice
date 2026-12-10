// One-shot structured questions to Claude Haiku through the Claude Code CLI on the BB server: no tools, no session.
import { execFile } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const resultSchema = z.object({ structured_output: z.unknown(), is_error: z.boolean() });
const children = new Set<ReturnType<typeof execFile>>();

export function stopHaiku() {
  for (const child of children) child.kill();
}

export function ask<T extends z.ZodType>(
  schema: T, instruction: string, data: unknown, executable: string, timeout = 25_000,
): Promise<z.infer<T>> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.CLAUDECODE;
    const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema);
    const child = execFile(executable || join(homedir(), ".local", "bin", "claude"), [
      "-p", "--model", "haiku", "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      "--setting-sources", "", "--no-session-persistence", "--system-prompt", instruction,
      "--output-format", "json", "--json-schema", JSON.stringify(jsonSchema),
    ], { cwd: tmpdir(), env, timeout, maxBuffer: 512 * 1024 }, (error, stdout) => {
      children.delete(child);
      if (error) return reject(new Error("Haiku is unavailable. Check Claude Code on the BB server."));
      try {
        const result = resultSchema.parse(JSON.parse(stdout));
        if (result.is_error) throw new Error();
        resolve(schema.parse(result.structured_output));
      } catch {
        reject(new Error("Haiku returned no usable answer."));
      }
    });
    children.add(child);
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(JSON.stringify(data));
  });
}

// Project names are matched as spoken: case, spaces and punctuation do not count.
export function normalize(text: string) {
  return text.toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]/gu, "");
}

export function projectMatches(spoken: string, name: string) {
  const key = normalize(spoken);
  const canonical = normalize(name);
  return key.length > 1 && (canonical === key || (key.length >= 5 && canonical.startsWith(key)));
}
