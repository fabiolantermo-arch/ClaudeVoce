# ClaudeVoce

Le sessioni di Claude Code del Mac sull’iPhone, scrivendo o a voce (gpt-live-1: tocca l’onda nel campo di testo). L’app assomiglia alla scheda Code dell’app Claude: all’avvio mostra le sessioni del Mac, come l’elenco dell’app Claude; ne apri una e vedi la cronologia, poi continui a scrivere o a parlare.

Stato e prossimi passi sono in [docs/progress.md](docs/progress.md); come è fatto, in [docs/architettura.md](docs/architettura.md).

## Accendere ClaudeVoce sul Mac

Doppio clic su **`Avvia ClaudeVoce.command`** nella cartella di ClaudeVoce: si apre una finestra del Terminale del Mac, da lasciare aperta. Se il programma si ferma per un errore riparte da solo; per spegnerlo, Ctrl-C o chiudi la finestra. (Da riga di comando: `npm run agente`.)

Va tenuto fuori dall’app Claude: in una scheda del Terminale dell’app Claude si spegne quando la sessione riparte.

Non chiede conferme e non apre porte sul Mac: si collega da solo al Worker. Usa il Claude Code installato, con il suo accesso (l’abbonamento): se `ANTHROPIC_API_KEY` è impostata lo dice, perché in quel caso pagheresti a consumo.

- **Quali sessioni si vedono:** di base, come nell’app Claude, quelle collegate al Controllo remoto, più quelle nate dal telefono. Il filtro in alto a destra offre anche «Solo le fissate» e «Tutte, anche le laterali». Le sessioni aperte solo nel terminale non si vedono (l’app Claude sul Mac non le conosce).
- **Continuare dal telefono una sessione dell’app Claude:** dipende da cosa sta facendo il Mac in quel momento.
  - Se l’app Claude **non la tiene accesa** (computer grigio nell’elenco), il telefono ci scrive direttamente: resta una sessione sola, e quando torni al Mac e scrivi lì, Claude sa già tutto.
  - Se l’app Claude **la tiene accesa ma è ferma** (computer verde), ClaudeVoce la mette prima in pausa sul Mac, come fa l’app Claude da sola con le sessioni ferme, e poi ci scrive direttamente. Sul Mac riparte da sola al primo messaggio.
  - Se sul Mac Claude **sta lavorando** in quella sessione, aspetta una tua risposta, o ha comandi in sottofondo, non la si tocca: il telefono continua una copia con tutta la cronologia, e la chat lo dice («continuo in una copia»). Per ritrovarla sul Mac serve «Continua sul Mac».
  - Non scrivere dal telefono e dal Mac nella stessa sessione nello stesso momento: uno dei due messaggi può perdersi.
- **«Continua sul Mac»** (il tasto col computer, in alto a destra nella sessione): apre nell’app Claude del Mac la conversazione fatta dal telefono, con tutta la cronologia e lo stesso nome. Da lì continui sul Mac. La sessione di prima resta nell’app Claude, ferma al punto in cui l’avevi lasciata: puoi archiviarla. Sul telefono sparisce dall’elenco (torna se la usi di nuovo sul Mac). Se poi scrivi ancora dal telefono, si riparte da quello che c’è sul Mac.
- **Permessi:** quelli che Claude Code chiederebbe nel terminale arrivano al telefono come scheda con «Consenti» e «Nega». Le regole già salvate restano valide.

## Installare o aggiornare l’app sull’iPhone

Con l’iPhone collegato (o sulla stessa rete Wi-Fi) e sbloccato:

```sh
bash ios/installa.sh
```

Lo script non disinstalla mai. Alla prima installazione copia anche la chiave dell’app; per ricopiarla, aggiungi `--chiave`.

## Provare senza Claude vero

```sh
node scripts/finto-claude.mjs    # un Claude finto al posto del programma del Mac: due sessioni finte, risposte a eco,
                                 # e con la parola «permesso» chiede un permesso
```

## Prove

```sh
npx tsc --noEmit
npm test                          # Worker, programma del Mac, cuore dell'app
node scripts/prova-locale.mjs     # tutta la catena sul Mac, con il Worker in locale
node scripts/prova-voce.mjs       # la voce, con un gpt-live-1 finto (non spende)
node ios/prova-rete.mjs           # il codice di rete vero dell'app (--cloud: contro il Worker pubblicato)
node ios/prova-simulatore.mjs     # l'app nel simulatore, con tocchi veri (Worker in locale e Claude finto)
node ios/prova-orologio.mjs       # l'app per l'Apple Watch nel suo simulatore (Worker in locale e Claude finto)
```
