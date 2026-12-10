import { cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import type { clientDiagnostic } from "./diagnostics";

type JournalRow = { seq: number; at: number; attemptId: string | null; kind: string; payload: string };
type ClientEvent = z.infer<typeof clientDiagnostic>;

export function createJournal(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE IF NOT EXISTS jarvis_journal (
      seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, attemptId TEXT, kind TEXT NOT NULL,
      payload TEXT NOT NULL, eventId TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS jarvis_journal_attempt ON jarvis_journal (attemptId, seq);`,
  ]);
  const insert = db.prepare(`
    INSERT INTO jarvis_journal (at, attemptId, kind, payload, eventId)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(eventId) DO NOTHING
  `);
  const last = db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM jarvis_journal");
  const range = db.prepare("SELECT seq, at, attemptId, kind, payload FROM jarvis_journal WHERE seq > ? ORDER BY seq LIMIT ?");
  const byAttempt = db.prepare("SELECT seq, at, attemptId, kind, payload FROM jarvis_journal WHERE attemptId = ? AND seq > ? ORDER BY seq LIMIT ?");
  const ingest = db.transaction((clientId: string, events: ClientEvent[]) => {
    for (const { id, at, attemptId, phase, ...details } of events) {
      insert.run(at, attemptId ?? null, phase, JSON.stringify({ clientId, ...details }), id);
    }
  });

  bb.cli.register(defineCli({
    name: "jarvis-voice",
    summary: "Read the local Jarvis Voice journal",
    commands: {
      journal: cliCommand({
        summary: "Read diagnostic events and conversations as JSON Lines",
        options: {
          after: { type: "integer", min: 0, max: Number.MAX_SAFE_INTEGER, default: 0, description: "Read after this sequence number" },
          limit: { type: "integer", min: 1, max: 100, default: 100, description: "Maximum rows (1–100)" },
          attempt: { type: "string", description: "Filter by recording or command attempt ID" },
        },
        run({ options: { after, limit, attempt } }) {
          const rows = (attempt ? byAttempt.all(attempt, after, limit) : range.all(after, limit)) as JournalRow[];
          return { exitCode: 0, stdout: rows.map(({ payload, ...row }) => JSON.stringify({ ...row, ...JSON.parse(payload) })).join("\n") };
        },
      }),
    },
  }));

  function write(kind: string, attemptId: string | undefined, details: Record<string, unknown>) {
    try {
      insert.run(Date.now(), attemptId ?? null, kind, JSON.stringify(details), null);
    } catch {
      bb.log.warn("Jarvis could not write a diagnostic event.");
    }
  }
  const lastSeq = () => (last.get() as { seq: number }).seq;
  return { ingest, write, lastSeq };
}
