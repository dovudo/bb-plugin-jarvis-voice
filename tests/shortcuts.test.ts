import assert from "node:assert/strict";
import { test } from "node:test";
import { isCommandKey, isToggleRecordingKey, recordChord, releasesCommand } from "../shortcuts";

const key = (partial: Partial<KeyboardEvent>) => ({
  code: "", key: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...partial,
}) as KeyboardEvent;

test("command recognizes the shifted tilde and Cyrillic key across layouts", () => {
  assert.equal(isCommandKey(key({ code: "Backquote", key: "~", metaKey: true, shiftKey: true }), null), true);
  assert.equal(isCommandKey(key({ code: "IntlBackslash", key: "Ё", metaKey: true }), null), true);
  assert.equal(isCommandKey(key({ code: "Backquote", key: "ё" }), null), false);
});

test("configured chord matches physical keys and modifier release ends a held command", () => {
  const captured = recordChord(key({ code: "KeyU", key: "г", metaKey: true, ctrlKey: true }));
  assert.ok(captured);
  assert.equal(isCommandKey(key({ code: "KeyU", key: "u", metaKey: true, ctrlKey: true }), captured), true);
  assert.equal(isCommandKey(key({ code: "KeyU", key: "u", metaKey: true }), captured), false);
  const held = { code: "Backquote", modifiers: ["Meta", "Shift"] };
  assert.equal(releasesCommand(held, key({ code: "MetaLeft", key: "Meta" })), true);
  assert.equal(releasesCommand(held, key({ code: "Backquote", key: "ё" })), true);
  assert.equal(releasesCommand(held, key({ code: "KeyA", key: "a" })), false);
});

test("the press-to-toggle binding recognizes the physical Y key across layouts", () => {
  assert.equal(isToggleRecordingKey(key({ code: "KeyY", key: "Н", metaKey: true, shiftKey: true })), true);
  assert.equal(isToggleRecordingKey(key({ code: "KeyY", key: "y", metaKey: true })), false);
  assert.equal(isToggleRecordingKey(key({ code: "KeyY", key: "Y", metaKey: true, shiftKey: true, altKey: true })), false);
});
