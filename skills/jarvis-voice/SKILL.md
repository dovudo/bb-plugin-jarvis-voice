---
name: jarvis-voice
description: "Use the Jarvis Voice panel for push-to-talk dictation, voice commands to BB threads, and spoken notices."
---

# Jarvis Voice

Hold Control+Option+J or F8 to give a voice command; hold the backquote key in a BB composer to dictate into the draft.
Commands go to one long-lived thread named Jarvis (pinned in Personal). It finds threads, reads them, forwards messages,
starts new threads and reports back by voice. Open Jarvis Voice in BB navigation to choose or preview a voice, set the
tempo, assign a shortcut, and type commands. Select a notice's reply action to answer a pending agent question by voice.
Use the BB thread itself for approvals.

Plugin settings: Language (en or ru), Notes for Jarvis (free text added to the dispatcher's instructions), Vocabulary
(names for speech recognition), Dispatcher model, Claude Code executable.

The backend uses BB's selected voice service for recognition, Claude Code on the BB server (Sonnet for the Jarvis
thread, Haiku for matching spoken answers), and Microsoft Edge voices through edge-tts. Check the Claude Code login and
the executable-path setting if commands get no reply.

The local journal records shortcut and microphone events, transcription and playback outcomes, commands, replies and
notices. Run `bb jarvis-voice journal` for JSON Lines, then use `--after <seq>` to paginate or `--attempt <uuid>` to
trace one operation. Rows are paginated by arrival order. The `at` field records event time in Unix milliseconds,
including for client events delivered in a later batch. For server warnings use `bb plugin logs jarvis-voice`.
The journal does not contain audio, dictation text, or unhandled keystrokes.
