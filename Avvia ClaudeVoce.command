#!/bin/bash
# Accende ClaudeVoce sul Mac in una finestra del Terminale tutta sua (fuori dall'app Claude).
# Doppio clic per avviarlo. Per spegnerlo: Ctrl-C, oppure chiudi la finestra.
cd "$(dirname "$0")" || exit 1
printf '\033]0;ClaudeVoce\007'
echo "ClaudeVoce: lascia aperta questa finestra. Ctrl-C per spegnere."
# Se si ferma per un errore riparte da solo; se lo spegni tu (Ctrl-C) o un altro ClaudeVoce prende il posto, no.
while true; do
  npm run --silent agente
  esito=$?
  [ $esito -eq 0 ] || [ $esito -eq 130 ] && break
  echo "ClaudeVoce si è fermato (codice $esito): riparto tra 5 secondi…"
  sleep 5
done
