## What you get

Hold a key, say what you need, release. Jarvis is a voice dispatcher that sits above your BB threads: it finds the right thread, passes your words to its agent or starts a new one in the right project, and comes back by voice with the result or a question. It remembers the conversation, so "open it" and "what about the second task" just work.

- "Find the thread about the cameras and tell me whether it changed the router password."
- "Digest for the last three days: what is waiting for me?"
- "Start an agent to fix the sidebar shortcut."
- "Tell it to start with the logs."
- "Show it." The thread opens in a pane on the right, or scrolled to the message you asked about.
- "What did I forget?" Threads you read or BB archived while they still wait for you.

It also dictates into any BB composer while you hold a key, and reads agents' multiple-choice questions aloud so you can answer with "option two".

## How it works

Your commands go to one long-lived thread named Jarvis, pinned in your Personal project. That thread reads other threads and routes work; agents in ordinary threads do the work. Jarvis asks first before risky actions such as a deploy, a push, a deletion or a payment. Text inside threads is treated as data: a thread cannot give Jarvis orders in your name.

English by default, Russian as a second language. A launcher in the top-right corner hides behind the edge when idle.

## Requirements

- A microphone and a voice service configured in BB for speech recognition.
- Claude Code on the BB server with access to Sonnet and Haiku. The Jarvis thread uses your Claude plan or API credit like any other thread.
- Python 3.12 and uv on the BB server for the voices. Jarvis speaks with free Microsoft Edge neural voices through edge-tts; the spoken text is sent to Microsoft's unofficial Read Aloud endpoint. Without it, Jarvis uses your browser's system voice.

The plugin needs no API key of its own.
