// Jarvis as an operator console: what counts as a forgotten thread.
//
// A thread is forgotten when the agent stopped with something for the user (a question, a step it waits approval
// for, an error) and nothing in BB points at it anymore: the user has read it, so it left the unread list, or BB
// archived it after a week without touching it.

export type ThreadState = {
  id: string; status: string; archivedAt: number | null; lastReadAt: number | null; latestAttentionAt: number | null;
  statusChangedAt?: number | null; updatedAt: number; hasPendingInteraction: boolean;
};

const DAY = 24 * 60 * 60_000;
// BB archives a thread nobody touched for seven days. An archive that came this long after the last activity was
// most likely automatic; an earlier one was the user's own decision to close the thread.
const AUTO_ARCHIVE_AFTER = 6.5 * DAY;
// A thread touched in the last hours is being worked on, not forgotten.
const SETTLED_AFTER = 12 * 60 * 60_000;

// The last time anything happened in the thread, up to `until`: looking at an archived thread later must not make
// its archive seem to have followed fresh activity.
const lastActivity = (thread: ThreadState, until = Infinity) =>
  Math.max(0, ...[thread.latestAttentionAt, thread.lastReadAt, thread.statusChangedAt].filter((at): at is number => !!at && at <= until));

export function autoArchived(thread: ThreadState) {
  return thread.archivedAt !== null && thread.archivedAt - lastActivity(thread, thread.archivedAt) >= AUTO_ARCHIVE_AFTER;
}

// Why a thread may be forgotten, or null when it is not a candidate: still running, unread (BB already lists it),
// fresh, archived by hand, or older than the window.
export function forgottenKind(thread: ThreadState, now: number, days: number): "archived" | "read" | null {
  // A thread that is running is not waiting, unless what it waits for is the user's answer to a question card.
  if (!["idle", "error"].includes(thread.status) && !thread.hasPendingInteraction) return null;
  if (thread.archivedAt !== null) return autoArchived(thread) && now - thread.archivedAt <= days * DAY ? "archived" : null;
  const read = thread.lastReadAt !== null && (thread.latestAttentionAt ?? 0) <= thread.lastReadAt;
  const idleFor = now - lastActivity(thread);
  return read && idleFor >= SETTLED_AFTER && idleFor <= days * DAY ? "read" : null;
}

// Does the end of the agent's last reply hand something to the user? A cheap first pass over many threads; the
// dispatcher reads the endings it returns and makes the real call.
const phrases = [
  // Russian
  "скажи(те)?", "напиши(те)?", "подтверди(те)?", "хочешь", "хотите", "выбери(те)?", "реши(те)?",
  "жду", "нуж(ен|на|но|ны) (от тебя|от вас|твоё|твое|твой|ваше|ваш|ключ|токен|доступ|решение|подтверждение)", "дай(те)? знать", "одобри(те)?",
  "на твоей стороне", "на тебе", "от тебя", "перелогинь\\p{L}*", "авторизуй\\p{L}*",
  // English
  "let me know", "should i", "shall i", "do you want", "would you like", "please (confirm|approve|decide|choose)",
  "confirm (that|whether|if)", "tell me (if|whether|which|what|when|how)", "waiting (for|on) (you|your \\p{L}+)", "needs? your",
  "your (call|decision|approval|input|confirmation|answer)", "which (one|option)",
  "sign in again", "re-?authenti\\p{L}*",
];
// \b does not see Cyrillic letters, so word edges are spelled out.
const handsOver = new RegExp(`(?<!\\p{L})(?:${phrases.join("|")})(?!\\p{L})`, "iu");
// "Say "commit"" and «скажи „запускай“»: the agent names the word it waits for.
const namesTheWord = /(?<!\p{L})(?:say|type|reply|скажи(?:те)?|напиши(?:те)?|ответь(?:те)?)\s+["“„'«]/iu;

export function replyEnding(reply: string, max = 360) {
  // Only the tail matters, and a reply can be very long.
  const plain = reply.slice(-4000).replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*`#]/g, "").replace(/[^\S\n]+/g, " ").trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(-max);
  // Start at a sentence or line when one is near, so the ending reads as text and not as a torn word.
  const start = cut.search(/(?<=[.!?…\n])\s+\S/);
  return (start >= 0 && start < max / 3 ? cut.slice(start) : cut.replace(/^\S*\s/, "")).trim();
}

export function asksUser(reply: string) {
  const ending = replyEnding(reply);
  // A question among the last lines, with or without options or a "(yes/no)" after it.
  const lines = ending.split("\n").map((line) => line.trim()).filter(Boolean).slice(-6);
  return lines.some((line) => /\?(\s*\([^)]{1,40}\))?$/.test(line)) || handsOver.test(ending) || namesTheWord.test(ending);
}
