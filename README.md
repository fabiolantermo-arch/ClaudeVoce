# ClaudeVoce

Use the Claude Code sessions running on your Mac from your iPhone and Apple Watch, by text or by voice.

The app looks like the Code tab of the Claude app: it lists the Mac's sessions, you open one, see its history and keep going by typing or talking. Permission requests that Claude Code would show in the terminal arrive on the phone as cards with "Allow" and "Deny".

## How it works

- **iPhone and Apple Watch app** (`ios/`, SwiftUI): session list, chat, voice calls, permission cards.
- **Cloudflare Worker** (`src/`, with a Durable Object called `Ponte`): the bridge between the phone and the Mac, plus the voice calls. Provider keys live only as Cloudflare secrets.
- **Mac program** (`mac/agente.mjs`, Claude Agent SDK): connects out to the Worker (it opens no ports on the Mac) and runs the sessions with the Claude Code installed on the Mac. Work started on the phone is handed back to the Claude app on the Mac automatically.

Architecture details (in Italian): [docs/architettura.md](docs/architettura.md). Setup and usage (in Italian): [LEGGIMI.md](LEGGIMI.md).

## Status

A personal project, built for one user and one Mac. It is not a multi-user service: no pairing flow, and no keys or accounts of its own. If you run it yourself you need your own Cloudflare Worker, your own app tokens and your own voice provider key. For products offered to others, Anthropic requires API-key authentication rather than claude.ai login (see the Claude Agent SDK documentation).

## Tests

```sh
npx tsc --noEmit
npm test                          # Worker, Mac program, app core
node scripts/prova-locale.mjs     # full chain on the Mac with a local Worker
node scripts/prova-voce.mjs       # voice, with a fake provider (no cost)
```

Not affiliated with or endorsed by Anthropic.
