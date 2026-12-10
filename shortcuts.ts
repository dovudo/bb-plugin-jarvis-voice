export type Chord = { code: string; label: string; meta: boolean; control: boolean; alt: boolean; shift: boolean };
const STORAGE = "jarvis-voice:shortcut";

export function readChord(): Chord | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE) ?? "null");
    if (!value || typeof value.code !== "string" || typeof value.label !== "string") return null;
    return typeof value.meta === "boolean" && typeof value.control === "boolean" &&
      typeof value.alt === "boolean" && typeof value.shift === "boolean" ? value : null;
  } catch {
    return null;
  }
}

export function saveChord(value: Chord | null) {
  if (value) localStorage.setItem(STORAGE, JSON.stringify(value));
  else localStorage.removeItem(STORAGE);
}

export function graveKey(event: KeyboardEvent) {
  return event.code === "Backquote" || ["ё", "`", "~"].includes(event.key.toLowerCase());
}

export function isCommandKey(event: KeyboardEvent, custom: Chord | null) {
  const { metaKey, ctrlKey, altKey, shiftKey, code } = event;
  if (custom && code === custom.code && metaKey === custom.meta && ctrlKey === custom.control &&
      altKey === custom.alt && shiftKey === custom.shift) return true;
  return (graveKey(event) && metaKey && !ctrlKey && !altKey) ||
    (code === "F8" && !metaKey && !ctrlKey && !altKey && !shiftKey) ||
    (code === "KeyJ" && ctrlKey && altKey && !metaKey && !shiftKey);
}

export function isToggleRecordingKey(event: KeyboardEvent) {
  return event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey &&
    (event.code === "KeyY" || event.key.toLowerCase() === "y");
}

export function recordChord(event: KeyboardEvent): Chord | null {
  if (!event.code || ["Control", "Alt", "Shift", "Meta", "Escape", "Tab", "Unidentified"].includes(event.key)) return null;
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !/^F\d+$/.test(event.code)) return null;
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.code;
  return {
    code: event.code, label: [event.metaKey && "⌘", event.ctrlKey && "⌃", event.altKey && "⌥", event.shiftKey && "⇧", key].filter(Boolean).join(" "),
    meta: event.metaKey, control: event.ctrlKey, alt: event.altKey, shift: event.shiftKey,
  };
}

export function releasesCommand(held: { code: string; modifiers: string[] }, event: KeyboardEvent) {
  // macOS can suppress release of the base key when Command is still held.
  return held.code === event.code || held.modifiers.includes(event.key);
}
