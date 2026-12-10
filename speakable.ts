// Text shown on screen may carry commit hashes, IDs, paths and markdown. None of it should be read aloud.
export function forSpeech(text: string) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\b([\w-]+\.(?:com|org|io|dev|app|net|ru|ai))\/[^\s,;]*[^\s,;.]/g, "$1")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/@thread:[\w-]+|\bthr_[a-z0-9]+\b|\bproj_[a-z0-9]+\b/gi, "")
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])(?:[0-9a-f]{7,12}|[0-9a-f]{40}|[0-9a-f]{64})\b/gi, "")
    // Only absolute or home paths: "Linear/GitHub/BB" and "15/12/2026" stay.
    .replace(/(?<![\w/])(?:~|\.{1,2})?(?:\/[\w.@-]+){2,}\/?|~\/[\w.@/-]+/g, "")
    .replace(/[`*#_]/g, "")
    .replace(/\(\s*[,;\s]*\)/g, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([,;])\1+/g, "$1")
    .replace(/[ \t]+/g, " ")
    .trim();
}

// A reply is spoken in parts, each synthesized by its own request. Microsoft produces audio at about the speed of
// speech, so a part is one or two sentences: about 160 characters, and never more than 300. The first part is
// the first sentence alone, so the first sound comes early. Line breaks are kept: they separate a question from its
// options.
const SOFT = 160;
const HARD = 300;

export function speechParts(text: string) {
  const pieces = text.trim().split(/(?<=[.!?…])([^\S\n]+)|(\s*\n\s*)/);
  const parts: string[] = [];
  let part = "";
  let gap = "";
  const push = () => { if (part) parts.push(part); part = ""; };
  for (let index = 0; index < pieces.length; index += 3) {
    const sentence = pieces[index]?.replace(/[^\S\n]+/g, " ").trim();
    const next = pieces[index + 2] !== undefined ? "\n" : " ";
    if (!sentence) { if (next === "\n") gap = "\n"; continue; }
    // A sentence joins the current part only while the part stays short.
    if (part && part.length + sentence.length + 1 > SOFT) push();
    for (const word of sentence.match(new RegExp(`\\S{1,${HARD}}`, "g")) ?? []) {
      if (!part) part = word;
      else if (part.length + word.length + 1 <= HARD) part += gap + word;
      else {
        push();
        part = word;
      }
      gap = " ";
    }
    if (!parts.length) push();
    gap = next;
  }
  push();
  return parts;
}
