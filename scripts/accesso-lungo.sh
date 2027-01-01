#!/bin/bash
# Crea l'accesso di lunga durata di Claude Code per il programma di ClaudeVoce e lo salva in
# private/claude-oauth-token (fuori da git, solo per l'utente), senza stamparlo. L'utente autorizza nel browser.
# Utente, 22 dicembre 2026: «2» (salvarlo da solo invece di copiarlo).
set -u
cd "$(dirname "$0")/.." || exit 1
umask 077
mkdir -p private
REG="private/.setup-token.log"
rm -f "$REG"
trap 'rm -f "$REG"' EXIT

echo "Si apre il browser: autorizza l'accesso. La chiave si salva da sola, non serve copiarla."
script -q "$REG" claude setup-token

node -e '
const fs = require("fs");
const testo = fs.readFileSync(process.argv[1], "utf8").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
const trovati = testo.match(/sk-ant-oat01-[A-Za-z0-9_-]{60,}/g);
if (!trovati) { console.log("Chiave non trovata: nessun file scritto."); process.exit(1); }
fs.writeFileSync("private/claude-oauth-token", trovati.at(-1) + "\n", { mode: 0o600 });
console.log("Chiave salvata in private/claude-oauth-token (" + trovati.at(-1).length + " caratteri, non mostrata).");
' "$REG" || exit 1

echo "Provo la chiave con una domanda brevissima…"
if CLAUDE_CODE_OAUTH_TOKEN="$(cat private/claude-oauth-token)" claude -p "Rispondi solo: ok" 2>/dev/null | grep -qi ok; then
  echo "La chiave funziona."
else
  echo "La chiave salvata non funziona: avvisa Claude."
  exit 1
fi
