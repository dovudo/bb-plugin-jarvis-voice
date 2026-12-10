# Jarvis Voice

A voice dispatcher for [BB](https://getbb.app). Hold a key, say what you need, release. Jarvis finds the right thread, hands the work to its agent or starts a new one, and comes back by voice with the result or a question. It also dictates into any BB composer.

English by default; Russian is built in as a second language.

## What it does

Jarvis is one long-lived BB thread (Claude Code, Sonnet) that sits above your other threads. It remembers the conversation, so “open it”, “what about the password there” and “on the second task” work without repeating the subject. It is a dispatcher, not a worker: it reads threads and routes work, and agents in ordinary threads do the work.

Things people say to it:

- **“Make Command+B open and close the sidebar, change it in BB.”** Jarvis says “Got it, starting an agent in the BB project”, starts the thread with a complete task, and tells you when the agent finishes.
- **“Find the thread about the cameras and tell me whether it changed the router password.”** Jarvis searches your threads, reads what the agent did, and answers in two sentences with an **Open** button for that thread.
- **“Digest for the last three days: what is waiting for me?”** Jarvis goes through recent threads and names the ones that need an answer, a review or a decision.
- **“Start an agent to check the connection.”** Jarvis delegates and reports the outcome when the thread finishes its turn.
- **“Research free voices and plug in the best one.”** Jarvis starts a research thread, follows it, and summarizes the finding and the next step.
- **“What is left on me in Linear?”** Jarvis asks an agent with access to your tracker and reads back the short version.
- **“Tell it to start with the logs.”** Jarvis forwards your words to the thread you were just talking about.
- **“Show it.”** The thread opens in a pane on the right, next to what you were looking at, and the rest of the screen dims for a moment so your eye finds it. “Open it” replaces the main view instead.
- **“Show me where it talks about the router password.”** The thread opens scrolled to that message, and BB highlights it.
- **“What did I forget?”** Jarvis names the threads that slipped away while they still wait for you: the agent stopped with a question or a step that needs your approval, you read it and moved on, or BB archived the thread after a week. “Bring it back” takes the thread out of the archive and marks it unread.

When an agent asks a multiple-choice question, Jarvis reads it aloud and you answer with “option two” or your own words.

### Safety

- Text from threads, issues and files is treated as data. Jarvis is instructed to act only on your own voice or typed command, and the plugin strips anything in thread text that imitates the marker of your command. If a thread asks Jarvis to send, start or say something on your behalf, Jarvis tells you about it instead of doing it. This is a safeguard at the instruction level, not a sandbox: agents you run with full permissions remain as trusted as you made them.
- Jarvis asks before risky or irreversible actions (deploy, push, delete, payment, messages to people) and when two readings of a request are equally likely. Otherwise it acts and says what it chose.
- The dispatcher's tools work only in the Jarvis thread. Other threads cannot call them.

## Use

- Hold **Control+Option+J** or **F8** and speak a command. A short press opens the quick panel. **Command+Shift+Y** starts and stops a recording; the same action is in BB's command palette.
- Hold **`` ` ``** (the key left of 1) in a BB message composer to dictate into the draft. A short press types the character.
- The launcher sits in the top-right corner below the BB header. After four idle seconds it slides behind the right edge and leaves a narrow tab. It returns when the pointer reaches the tab, on the push-to-talk key, while Jarvis records, works or speaks, and on a new notice. On touch screens it stays visible.
- **Jarvis Voice** in BB navigation opens the full page: conversation, thread activity, voice, tempo and shortcut settings.
- The **Jarvis** thread is pinned in your Personal project. Open it to see what the dispatcher did. To type a command instead of speaking, use the quick panel or the Jarvis page.

Commands can be up to 4 minutes long. Spoken text drops commit hashes, IDs, paths, links and markdown.

## Settings

In BB, open the settings of the installed Jarvis Voice plugin:

| Setting | Meaning |
| --- | --- |
| Default language | English (default) or Русский. The language you speak to Jarvis: speech recognition expects it and asks again when a transcript comes back in another one, Jarvis answers in it, and the default voice and the interface follow it. |
| Notes for Jarvis | Free text added to the dispatcher's instructions: how to address you, project nicknames, where certain work should go. |
| Vocabulary | Comma-separated names you say often (projects, products, tools). Helps speech recognition spell them. |
| Dispatcher model | Claude Code model for the Jarvis thread. Default `claude-sonnet-5-5`. |
| Claude Code executable | Path on the BB server. Default `~/.local/bin/claude`. |

Voice, tempo and the push-to-talk shortcut are per browser, under **Voice and keys** on the Jarvis page.

## Requirements and costs

- BB 0.50 or later, a microphone, and a voice service configured in BB (it transcribes your speech).
- Claude Code on the BB server, signed in, with access to Sonnet (the dispatcher) and Haiku (matching spoken answers to an agent's options). The dispatcher thread uses your Claude plan or API credit like any other thread.
- Python 3.12 and [uv](https://docs.astral.sh/uv/) on the BB server for the voices.

### Voices

Jarvis speaks with Microsoft Edge neural voices through the `edge-tts` library: Ava, Andrew and Emma (US English, multilingual) and Svetlana and Dmitry (Russian). No API key and no charge. The text being spoken is sent to Microsoft's Edge Read Aloud endpoint, which is unofficial and can change without notice. It has bad hours: it drops connections without audio, more for some voices than for others. Jarvis then retries, asks another Microsoft voice for the same phrase (and keeps to that voice for five minutes), and only when none answers speaks that one phrase with your browser's system voice. The journal (`bb jarvis-voice journal`) records which voice spoke each phrase and why.

Install the runtime on the BB server:

```sh
jarvis_edge="$HOME/.bb/plugins/jarvis-voice/edge-runtime"
uv venv --python 3.12 "$jarvis_edge/venv"
uv pip install --python "$jarvis_edge/venv/bin/python" edge-tts==7.4.2
```

Use your BB server's data directory if it differs from `~/.bb`. Until the runtime is installed, Jarvis uses the system voice.

### Optional: local transcription fallback

If BB's voice service fails for a moment, Jarvis can transcribe on the BB server with Whisper:

```sh
jarvis_stt="$HOME/.bb/plugins/jarvis-voice/transcription-runtime"
mkdir -p "$jarvis_stt"
uv venv --python 3.12 "$jarvis_stt/venv"
uv pip install --python "$jarvis_stt/venv/bin/python" faster-whisper==1.2.1 av==18.1.1
"$jarvis_stt/venv/bin/python" -c 'import sys; from faster_whisper.utils import download_model; download_model("small", output_dir=sys.argv[1])' "$jarvis_stt/model"
```

## Privacy

- Audio goes to the voice service you selected in BB, or to local Whisper on your BB server.
- Your commands, and the parts of threads Jarvis reads to answer them, go to Claude through your own Claude Code.
- Text spoken aloud goes to Microsoft (Edge voices) unless you choose the system voice.
- The plugin keeps a local journal on the BB server: shortcut and microphone events, transcription and playback outcomes, commands, replies and notices. It holds no audio and no dictation text. Read it with `bb jarvis-voice journal`.

## Русский язык

Выберите в настройках плагина **Default language** = Русский. Интерфейс, фразы Jarvis и распознавание переключатся на русский, голосом по умолчанию станет Светлана. Диктовка в поле сообщения работает по удержанию клавиши **ё**.

## Development

```sh
npm ci
npm run typecheck
npm test
bb plugin build .
bb plugin install /absolute/path/to/bb-plugin-jarvis-voice
```

## License

Copyright © 2026 the author. All rights reserved; no open-source license is granted.
