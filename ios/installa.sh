#!/bin/bash
# Installa o aggiorna ClaudeVoce sull'iPhone collegato e sbloccato. Non disinstalla mai (storico e Portachiavi restano).
#   bash ios/installa.sh            compila, firma, installa e apre l'app
#   bash ios/installa.sh --chiave   in più copia la chiave dell'app (private/app-token) nell'app, che la sposta nel
#                                   Portachiavi al primo avvio e cancella il file. Alla prima installazione lo fa da sé.
set -euo pipefail

RADICE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
DISPOSITIVO="${CLAUDEVOCE_DEVICE_ID:-00008150-001C0C2A3678401C}"
TEAM="WSWBA8D765"
BUNDLE="it.fabiolantermo.claudevoce"
LOG="$RADICE/work/iphone"
COSTRUZIONE=""

fine() {
  local esito=$?
  case "$COSTRUZIONE" in /private/tmp/claudevoce-build.*) rm -rf "$COSTRUZIONE" ;; esac
  [[ $esito -ne 0 ]] && printf '\nInstallazione non completata. L’app già presente non è stata toccata. Log: %s\n' "$LOG/build.log"
  exit "$esito"
}
trap fine EXIT

mkdir -p "$LOG"
command -v xcodebuild >/dev/null || { printf 'Serve Xcode.\n'; exit 1; }
[[ "$(security find-identity -v -p codesigning)" == *'Apple Development:'* ]] || { printf 'Nessun certificato Apple Development valido: controlla l’account in Xcode.\n'; exit 1; }
ELENCO="$(xcrun devicectl list devices 2>/dev/null || true)"
RIGA="$(printf '%s\n' "$ELENCO" | grep -F "$DISPOSITIVO" || true)"
if [[ -z "$RIGA" || "$RIGA" == *unavailable* ]] || ! xcrun devicectl device info details --device "$DISPOSITIVO" --timeout 20 > "$LOG/dispositivo.log" 2>&1; then
  printf 'iPhone non raggiungibile: collegalo (o mettilo sulla stessa rete Wi-Fi del Mac), sbloccalo e autorizza il Mac.\n'; exit 1
fi

copiaChiave=0
[[ "${1:-}" == "--chiave" ]] && copiaChiave=1
APPS="$(xcrun devicectl device info apps --device "$DISPOSITIVO" --timeout 30 2>/dev/null || true)"
if [[ "$APPS" != *"$BUNDLE"* ]]; then
  printf 'Prima installazione: copierò anche la chiave dell’app.\n'; copiaChiave=1
fi
if [[ $copiaChiave -eq 1 ]]; then
  [[ -f "$RADICE/private/app-token" ]] || { printf 'Manca private/app-token.\n'; exit 1; }
fi

printf 'Compilazione e firma…\n'
# Fuori da Documenti: i metadati di sincronizzazione rovinano la firma.
COSTRUZIONE="$(mktemp -d /private/tmp/claudevoce-build.XXXXXX)"
APP="$COSTRUZIONE/Build/Products/Debug-iphoneos/ClaudeVoce.app"
if ! xcodebuild -quiet -project "$RADICE/ios/ClaudeVoce.xcodeproj" -scheme ClaudeVoce -configuration Debug \
  -destination 'generic/platform=iOS' -derivedDataPath "$COSTRUZIONE" -allowProvisioningUpdates \
  DEVELOPMENT_TEAM="$TEAM" build > "$LOG/build.log" 2>&1; then
  tail -n 30 "$LOG/build.log"; exit 1
fi
codesign --verify --deep --strict "$APP"
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$APP/Info.plist")" == "$BUNDLE" ]] || { printf 'Identificativo inatteso: annullato.\n'; exit 1; }
FIRMA="$(codesign -d --verbose=2 "$APP" 2>&1)"
[[ "$FIRMA" == *"TeamIdentifier=$TEAM"* ]] || { printf 'Team di firma inatteso: annullato.\n'; exit 1; }

printf 'Installazione sull’iPhone…\n'
xcrun devicectl device install app --device "$DISPOSITIVO" "$APP" --timeout 90 > "$LOG/installazione.log" 2>&1 || { tail -n 15 "$LOG/installazione.log"; exit 1; }

# L'app per l'Apple Watch sta dentro quella dell'iPhone: se l'orologio è raggiungibile la si installa anche lì. Se non
# riesce non è un errore: l'app dell'iPhone è già installata, e l'orologio si può aggiornare alla prossima occasione.
OROLOGIO_APP="$APP/Watch/ClaudeVoceWatch.app"
OROLOGIO="$(xcrun devicectl list devices 2>/dev/null | awk '/Apple Watch/ && /available/ && /physical/' | grep -oE '[0-9A-F]{8}-[0-9A-F]{16}' | head -n 1 || true)"
if [[ -d "$OROLOGIO_APP" && -n "$OROLOGIO" ]]; then
  printf 'Installazione sull’Apple Watch…\n'
  if xcrun devicectl device install app --device "$OROLOGIO" "$OROLOGIO_APP" --timeout 120 > "$LOG/orologio.log" 2>&1; then printf 'Apple Watch aggiornato.\n'
  else printf 'Apple Watch non aggiornato (orologio non raggiungibile o bloccato): riprova più tardi.\n'; fi
else
  printf 'Apple Watch non raggiungibile: l’app dell’orologio non è stata aggiornata.\n'
fi

if [[ $copiaChiave -eq 1 ]]; then
  printf 'Copia della chiave nell’app…\n'
  xcrun devicectl device copy to --device "$DISPOSITIVO" --source "$RADICE/private/app-token" --destination Documents/chiave-app \
    --domain-type appDataContainer --domain-identifier "$BUNDLE" --timeout 60 > "$LOG/chiave.log" 2>&1 || { tail -n 10 "$LOG/chiave.log"; exit 1; }
fi

printf 'Apertura di ClaudeVoce…\n'
if ! xcrun devicectl device process launch --device "$DISPOSITIVO" --terminate-existing "$BUNDLE" --timeout 30 > "$LOG/avvio.log" 2>&1; then
  if grep -qi "locked" "$LOG/avvio.log"; then printf 'Installata. L’iPhone è bloccato: sbloccalo e apri ClaudeVoce.\n'; exit 0; fi
  tail -n 10 "$LOG/avvio.log"; exit 1
fi
printf 'Fatto: ClaudeVoce è installata e aperta.\n'
