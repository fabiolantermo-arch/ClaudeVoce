# ClaudeVoce guide

Your Mac's Claude Code sessions on the iPhone, by text or by voice (tap the wave in the text field). The app looks like the Code tab of the Claude app: at launch it shows the Mac's sessions, like the Claude app's list; you open one and see its history, then keep typing or talking.

**Voice works inside any session**, unlike the official Claude app, where voice chat stays outside Claude Code sessions: open a session, tap the wave and speak, and what you say goes to Claude Code in that session.

How it is built: [docs/architecture.md](docs/architecture.md).

## Starting ClaudeVoce on the Mac

Double-click **`Avvia ClaudeVoce.command`** in the ClaudeVoce folder: a Terminal window opens on the Mac, to be left open. If the program stops because of an error it restarts by itself; to turn it off, press Ctrl-C or close the window. (From the command line: `npm run agente`.)

Keep it outside the Claude app: in a terminal tab of the Claude app it shuts down when the session restarts.

It asks for no confirmations and opens no ports on the Mac: it connects to the Worker by itself. It uses the installed Claude Code with its own login: if `ANTHROPIC_API_KEY` is set it tells you, because in that case usage is billed per request.

- **Which sessions you see:** by default, as in the Claude app, those connected to Remote Control, plus those started from the phone. The filter at the top right also offers "Pinned only" and "All, including side chats". Sessions opened only in the terminal are not shown (the Claude app on the Mac does not know about them).
- **Continuing a Claude app session from the phone:** it depends on what the Mac is doing at that moment.
  - If the Claude app is **not keeping it running** (grey computer in the list), the phone writes into it directly: it stays a single session, and when you go back to the Mac and write there, Claude already knows everything.
  - If the Claude app **keeps it running but it is idle** (green computer), ClaudeVoce first pauses it on the Mac, as the Claude app does by itself with idle sessions, and then writes into it directly. On the Mac it restarts by itself at the first message.
  - If Claude **is working** in that session on the Mac, is waiting for your answer, or has background commands, it is left alone: the phone continues a copy with the whole history, and the chat says so ("continuing in a copy"). To find it on the Mac, use "Continue on the Mac".
  - Do not write from the phone and from the Mac into the same session at the same moment: one of the two messages may get lost.
- **"Continue on the Mac"** (the computer button at the top right of the session): opens in the Claude app on the Mac the conversation held on the phone, with its whole history and the same name. From there you continue on the Mac. It also happens by itself, in the background, 15 seconds after a reply if you do not write again from the phone. The earlier session stays in the Claude app, stopped where you left it: you can archive it. On the phone it disappears from the list (it comes back if you use it again on the Mac). If you then write again from the phone, it starts again from what is on the Mac.
- **Permissions:** those Claude Code would ask in the terminal reach the phone as a card with "Allow" and "Deny". Rules already saved remain valid.

## Installing or updating the app on the iPhone

With the iPhone connected (or on the same Wi-Fi network) and unlocked:

```sh
bash ios/installa.sh
```

The script never uninstalls. On the first install it also copies the app key; to copy it again, add `--chiave`.

## Trying it without the real Claude

```sh
node scripts/finto-claude.mjs    # a fake Claude in place of the Mac program: two fake sessions, echo replies,
                                 # and with the word "permesso" it asks for a permission
```

## Tests

```sh
npx tsc --noEmit
npm test                          # Worker, Mac program, app core
node scripts/prova-locale.mjs     # the whole chain on the Mac, with a local Worker
node scripts/prova-voce.mjs       # voice, with a fake gpt-live-1 (no cost)
node ios/prova-rete.mjs           # the app's real network code (--cloud: against the deployed Worker)
node ios/prova-simulatore.mjs     # the app in the simulator, with real taps (local Worker and fake Claude)
node ios/prova-orologio.mjs       # the Apple Watch app in its simulator (local Worker and fake Claude)
```
