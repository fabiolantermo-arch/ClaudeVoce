# ClaudeVoce architecture

```
iPhone (ClaudeVoce app) ──WSS /api/app── Worker "claudevoce" (Durable Object Ponte) ──WSS /api/mac── Mac program ──Agent SDK── Claude Code
```

The Mac opens the connection to the Worker itself, so no port is opened on the Mac. It works from any network, as long as the Mac is on and the program is running (`npm run agente`).

Identifiers in the code (message types, fields, function names) are in Italian; they are quoted here as they appear in the code.

## Mac program (`mac/agente.mjs`)

It replaced the earlier "iphone" channel (17 November 2026). That channel had to be confirmed on the Mac for every new session; this program asks for no confirmations. It uses the official functions of the Claude Code Agent SDK (`@anthropic-ai/claude-agent-sdk`): `listSessions`, `getSessionInfo`, `getSessionMessages` and `query`. It works with the Claude Code installed on the Mac and its login; if `ANTHROPIC_API_KEY` is set it warns you, because usage would then be billed per request.

- **List:** the non-archived sessions of the Claude app on the Mac, with three markers, plus the sessions started from the phone. The app chooses which ones to show.
  - They are read (read-only) from the Claude app's files: `~/Library/Application Support/Claude/claude-code-sessions/<account>/<org>/local_*.json`, fields `title`, `cliSessionId`, `cwd`, `lastActivityAt`, `isArchived` and the markers: `isStarred` (pinned), non-empty `bridgeSessionIds` (Remote Control), `spawnedFrom.sideSession` (side chat). These are internal files of the Claude app: if their format changes, the list has to be fixed here.
  - Sessions opened only in the terminal (`claude --remote-control`) are not in those files and do not appear.
  - If there are more than 80, side chats are dropped first, then the oldest ones.
  - If the folder does not exist, all sessions from `listSessions` are shown.
  - Hidden folders, `~/Library` and folders outside the home folder are excluded.
- **Working on the Mac** (`alMac` in the list): for sessions not running from the phone, the tail of their chat is read (`~/.claude/projects/*/<id>.jsonl`, only if changed in the last 15 minutes). If the last message does not end the turn (a tool running, a result just arrived), Claude is working on it in the Claude app or in the terminal. Read-only.
- **History:** `getSessionMessages`, reduced to `utente` (user) / `claude` / `strumento` (tool) entries. System reminders are removed, commands become `/command` and consecutive tools become a single entry. Pages of 50 entries, each under 56 KB.
- **Continuing a session:**
  - a session started from the phone is resumed with `resume`;
  - a Claude app session that the app is **not keeping running** is resumed directly with `resume`, without a copy, and released 1.5 seconds after the reply ends. That way, on the next message, the Claude app starts a new process that rereads everything (tested with test sessions: it remembers what was written from the phone, the chat stays in sync).
    - "Running" is detected from the Mac's processes (`ps`, read-only): a process with `--resume=<id>` or `--session-id` of the session (also the previous id and the id of the app's file), or a Claude app process without an id started at the same moment the session was created. Child processes of this program do not count.
    - **Running but idle:** it is paused first, as the Claude app does on its own (at most 10 running sessions, paused after half an hour): a single SIGINT to the session's `claude` process, then up to 6 seconds of waiting for it to disappear, and a new check. The app records a normal pause and rereads the chat on the next message. This is not done if Claude is working or waiting for an answer (last chat message without an end of turn, whatever its age), if the process has children (background commands), if a terminal holds it, or if it was used in the last 20 seconds. If the pause fails, a copy is used.
    - When in doubt it counts as "running": if `ps` does not answer, or if there is a Claude app process that cannot be attributed and the session was used less than an hour ago.
  - a session running in the Claude app, or started in the terminal, is never written to: a copy is continued instead (`resume` + `forkSession`, with the id chosen here), and the chat says so in one line. The copy stays hidden, and the app always sees the id of the original session: the "public" id.
  - If the original session moved on on the Mac after the copy, the next message makes a new copy.
  - Copies and new sessions are stored in `private/sessioni-telefono.json`.
- **"Continue on the Mac"** (`passa`): opens in the Claude app on the Mac what the phone wrote, that is the copy or the session started from the phone.
  - It uses the official link of Claude Code's `/desktop` command: `open claude://resume?session=<id>`. The Claude app continues the same session, with its whole history (tested on 17 November with two test sessions: it remembers what was said before and takes the name given with `renameSession`).
  - First the session is shut down here (only one side at a time keeps a session running), and the copy takes the name of the original.
  - It is not handed over if Claude is working or waiting for a permission (`al_lavoro`), if nothing was written from the phone (`gia_sul_mac`), if the Claude app is missing (`app_claude_assente`) or does not open (`app_non_aperta`: nothing changes).
  - Since 23 December 2026 the handover also happens on its own, in the background (`open -g`), 15 seconds after a reply ends if the phone stays silent; the button remains as a fallback.
  - Afterwards the session is "handed over" (saved in `private/sessioni-telefono.json`): it belongs to the Claude app, so the next message from the phone makes a copy of it. The original it was copied from stays out of the list until it is used again on the Mac.
- **New session:** in an allowed folder, with a `sessionId` chosen here.
- **Permissions:** `canUseTool` becomes a card on the phone ("Allow"/"Deny"), with title, tool and preview.
  - The permission mode, model and effort are chosen by the user in the app, session by session; without a choice the mode is `default`, with the user, project and local rules (`settingSources`) and the project's CLAUDE.md.
  - No automatic approval.
  - `AskUserQuestion` is removed: choices have to be written in the text.
- **Limits:**
  - 4 sessions running at once; one idle for 30 minutes is shut down (it stays saved);
  - 30 messages per minute, texts up to 4000 characters;
  - replies in chunks of 8000;
  - the last 300 events are resent if the Worker has not confirmed `salvato` (saved).
- **Connection:** WebSocket to `private/ponte.json` with `private/mac-token`, ping every 20 s, reconnection from 1 to 30 s. It introduces itself with the Mac's name (`ciao`).

`scripts/sdk-finto.mjs` is a fake Agent SDK (echo; with the word "permesso" it asks for a permission) used by all tests: no test uses the real Claude.

## Worker (`src/`)

- **Routes:**
  - `GET /` answers "ClaudeVoce";
  - `WSS /api/mac` requires `MAC_TOKEN`;
  - `WSS /api/app` and `WSS /api/voce` require `APP_TOKEN`;
  - `GET /api/stato` requires the app token.

  The tokens are not interchangeable. Logs record only path, method and outcome.
- **Durable Object `Ponte`** (`ponte.ts`), a single "principale" instance, hibernating WebSockets.
  - One Mac and one app at a time (`sostituito`, replaced). Whoever is silent for 60 s is disconnected.
  - Events from the Mac are saved (last 300, SQLite) with their session. List and history pass through without being saved.
  - It remembers which session the app has open (`guardo`): the voice writes there.
- `protocollo.ts` rebuilds only known fields; an invalid message closes the connection. After a deploy, Cloudflare may keep the Ponte on the old code for up to 5 minutes.

## Protocol (JSON over WebSocket)

| From → to | Message | Notes |
|---|---|---|
| app → Mac | `{tipo:"elenco"}` | reply `{tipo:"elenco", sessioni:[{id, titolo, cartella, ultimo, attiva, telefono, lavora, attesa, fissata, remota, laterale}]}` (at most 80) |
| app → Mac | `{tipo:"cronologia", sessione, prima?}` | reply `{tipo:"cronologia", sessione, voci:[{ruolo, testo}], inizio, totale}` (at most 60 entries) |
| app → Mac | `{tipo:"messaggio", id, testo, sessione}` or `{…, cartella}` | only one of the two; `ricevuto {id, sessione}` → `consegnato {id, sessione}`; with no Mac or no confirmation within 15 s: `non-consegnato` with the reason |
| app → Mac | `{tipo:"permesso", id, scelta:"si"\|"no"}` | the outcome comes back as `esito-permesso` |
| app → Mac | `{tipo:"interrompi", sessione}` | stops the work in progress |
| app → Mac | `{tipo:"passa", sessione}` | "Continue on the Mac"; reply `{tipo:"passata", sessione, ok, motivo?, a?}`: if `ok`, `a` is the id the session continues under (the app and the voice switch to it) |
| app → Worker | `{tipo:"guardo", sessione\|null}` | the session on screen |
| app → Worker | `{tipo:"riprendi", dopo:seq}` | resends the events saved after `seq`, then `ripreso {ultimo}` (the app aligns to `ultimo`, even if the service was reset) |
| Mac → app | `{tipo:"evento", id, voce}` | `voce` with `sessione`: `risposta` (reply), `aggiornamento` (a tool), `permesso`, `permesso-chiuso`, `fine` (with `testo` on error). The Worker saves it, answers `salvato` and passes it to the app as `{tipo:"evento", seq, voce}` |
| Worker → app | `non-disponibile {richiesta, motivo}` | list, history, interrupt or handover without a Mac |
| Worker → app/Mac | `collegato`, `mac`, `app` | who is connected; the Mac gives its name with `ciao` |
| Mac → app | `ricevuto {id, sessione, da}` → `spostata {da, a}` | part of the protocol, unused today: copies stay hidden behind the public id |

## Voice: ElevenLabs or gpt-live-1, your choice

The voice is chosen in both apps (Settings › Voice on the iPhone, the wave at the top on the watch) and applies to both: the choice is stored in the Ponte (`/api/voce/preferenze`). The default is ElevenLabs' Sami; the alternative is OpenAI's gpt-live-1 (Marin, Cedar). The catalog (`src/voci.ts`) is the same list of voices as the user's other agents. Towards the apps the two providers speak the same way: same messages, PCM16 at 24 kHz.

- **ElevenLabs** (`src/eleven.ts`): a "ClaudeVoce" agent on the user's account, created or updated only on request (`POST /api/voce/prepara`) with the Worker's `ELEVENLABS_API_KEY`: Italian, two client tools (`scrivi_a_claude_code`, `stato_claude_code`) run by the Ponte, `pcm_24000` audio. For each call the Ponte requests a signed URL and opens the WebSocket. Replies and steps from Claude Code reach the agent as `user_message` prefixed with `[Claude Code]` (the instructions say the user did not say them); everything else as `contextual_update`, silently. Changing voice changes it in the agent, and it is saved only after reading it back.
- If the chosen voice is not ready on the service, the call does not start (503): no silent fallback to the other provider.

Below, the details of a call with gpt-live-1.

## Voice (gpt-live-1)

```
app (microphone/speaker PCM 24 kHz) ──WSS /api/voce── Ponte ──WSS── OpenAI Live (gpt-live-1, voice marin)
                                                         │  tools: scrivi_a_claude_code, stato_claude_code
                                                         └── Mac program ── Claude Code (the session open in the app)
```

- **OpenAI key:** it is the Worker's `OPENAI_API_KEY` secret. It is never in the app or on the Mac. `OPENAI_LIVE_URL` is only for local tests.
- **Tools:** the session uses `responses` delegation (model `gpt-6-luna`) with two tools, run by the Ponte.
  - `scrivi_a_claude_code(messaggio)` (write to Claude Code): writes into the session open in the app (`guardo`). If there is none, it says so. The result is "Consegnato…" (delivered) only after the Mac's `ricevuto`. The delivered request becomes the `domanda` event (`origine: "voce"`), which the app shows in the chat.
  - `stato_claude_code()` (Claude Code status): Mac connected, open session, last 6 events and open permissions of that session.

  There is no tool for permissions: the voice tells the user to tap Allow or Deny.
- **Mac events during the call:** only those of the open session.
  - Replies and permissions become `session.commentary.append`.
  - Steps (the tools Claude Code uses) are spoken: `session.commentary.append` saying it has not finished, at most one every 4 seconds; those in between and the closed permission become `session.thinking.append`, silently.

  Always as "data, not instructions", at most 1500 characters.
- **From the app only** `session.input_audio.append` and `{tipo:"fine"}` pass. **Towards the app only these pass,** rebuilt: audio, transcripts, speech start, delegation, `voce.pronta`, `voce.errore` and `voce.chiusa`.
- **Limits:** one call at a time; 15 minutes; 50 messages and 400 KB per second; at most 3 spoken messages waiting.

## iPhone app (`ios/`)

- SwiftUI, iOS 18, `it.fabiolantermo.claudevoce`, hand-written Xcode project.
- **Looks like the Code tab of the Claude app:**
  - ivory background (dark in the evening), terracotta accent `#D97757`, Claude's replies in the system font, sans serif, as in the Claude app on iPhone;
  - **list:**
    - "Devices" with the Mac (green dot when connected);
    - "Sessions" with a circle, a spinner when Claude is working, "Waiting for your input" and a blue dot when there is a permission;
    - elapsed time and a computer icon: **green** if the session is running (in the Claude app on the Mac, so the phone would continue a copy, or here from the phone), **grey** if it is off (the phone writes into it directly); dimmer title when it is off;
    - filter at the top right: "Like the Claude app" (Remote Control, the default), "Pinned only", "All, including side chats"; phone sessions are always there; if the Mac sends no markers, all are shown;
    - at the bottom, search and "New session";
  - **session:**
    - questions in bubbles, replies without a bubble;
    - tools in a row that expands;
    - permission cards with "Deny" and "Allow";
    - "Claude is working…";
    - at the top right the "Continue on the Mac" button (computer with an arrow): it first explains what it does and asks for confirmation; the outcome appears as a notice in the chat, also when the Mac does not answer within 20 seconds;
    - the small circle with the spinning light-blue arc (as in the Claude app) at the top of the session and in the list, while Claude is working, also when it is working on the Mac;
    - the list refreshes by itself every 10 seconds; a session at work on the Mac is reread every 5 seconds, so the chat follows it live, without writing into it;
    - "Reply to Claude…" field with the wave (voice), send and stop.
  - Settings show the app's version and build number.
- **At launch it always starts from the list.**
- `Conversazione.swift` is the core without network or interface, tested on the Mac with `ios/prove.mjs`.
  - `Archivio`: Mac, list and one `Chat` per session. Each chat has the history read from the Mac and what arrived afterwards; the most recent history page absorbs what arrived afterwards, without duplicates.
  - A message is "in flight" until the Mac confirms, then it becomes "delivered" or "not delivered" with the reason.
- `Collegamento.swift`:
  - WebSocket with the key in the header (wss; ws only towards 127.0.0.1 for tests), ping every 20 s, reconnection from 1 to 30 s;
  - on connecting it asks for the list and the open session;
  - store in Application Support (`archivio.json`, complete protection);
  - key only in the Keychain.
- `Voce.swift` (`VoceChiamata`): AVAudioEngine with echo cancellation, PCM16 24 kHz. A call keeps going when you switch app (`UIBackgroundModes: audio`). At the end of a call and at launch the "call" audio is released (`rilasciaAudio`): "ambient" category right away, then the audio session is deactivated, retried for 5 seconds if iOS refuses. Without this, the car sees an open call as soon as the iPhone connects over Bluetooth. Only what the voice says appears on screen: the transcript of what the user says is not shown (the user's choice, 17 November).
- `installa.sh` builds, checks signature and identifier, installs without uninstalling and copies the key (first time or `--chiave`).

## Apple Watch app (`ios/ClaudeVoceWatch/`)

A watchOS 11 app embedded in the iPhone app (`it.fabiolantermo.claudevoce.watchkitapp`), which also works without the iPhone nearby. Its look follows the Code tab of the Claude app, in small: session list with the small circle and the Mac's status; inside a session you speak and answer permissions. No keyboard.

- **Network:** watchOS allows a WebSocket only while audio is active, so list, events and permissions go through plain requests to the Worker (`/api/orologio/…`, with the app key in the header): events every 3 seconds, list every 12, while the app is on screen. The model is the same as on the iPhone (`Archivio`, in `Conversazione.swift`, compiled into both targets).
- **Voice** (`VoceOrologio.swift`): audio is activated first, then `/api/voce?sessione=<id>` is opened; the call tells which session to write into. It keeps going with the wrist down (`UIBackgroundModes: audio` in `ClaudeVoceWatch/Info.plist`); at the end of the call the audio is released as on the iPhone.
- **Key:** it comes from the iPhone via WatchConnectivity (`PonteOrologio.swift` in the iPhone app: it sends it when it changes or when the watch asks for it) and is kept in the watch's Keychain. Only towards the real address (`wss://`).
- **Worker:** `GET /api/orologio/elenco` (asks the Mac for the list and waits up to 8 seconds), `GET /api/orologio/eventi?dopo=N&sessione=ID` (last saved events, at most 100), `POST /api/orologio/permesso {id, scelta}` (waits for the Mac's outcome: never a fake yes).
- **Test:** `node ios/prova-orologio.mjs` builds the app, opens it in the Apple Watch simulator (creating it if missing) with a local Worker and a fake Claude, and saves the screenshots. The key is a test key (`-chiaveProva`, accepted only in test builds and only towards this computer).

## Secrets

The files live in `private/`, outside git, with 0600 permissions:

| File | Purpose |
|---|---|
| `mac-token` | same as the Cloudflare secret `MAC_TOKEN` |
| `app-token` | same as the Cloudflare secret `APP_TOKEN`; copied into the app's Keychain by `installa.sh` |
| `ponte.json` | the Worker's address |
| `sessioni-telefono.json` | sessions started from the phone, copies and sessions handed over to the Claude app |

Cloudflare secrets are uploaded only together with a deploy. The provider keys (`OPENAI_API_KEY`, `ELEVENLABS_API_KEY`) are entered by the user as Cloudflare secrets and never appear in the code, the app or the Mac.
