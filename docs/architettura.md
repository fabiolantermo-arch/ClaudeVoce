# Architettura di ClaudeVoce

```
iPhone (app ClaudeVoce) ──WSS /api/app── Worker «claudevoce» (Durable Object Ponte) ──WSS /api/mac── programma sul Mac ──Agent SDK── Claude Code
```

Il Mac apre lui la connessione verso il Worker, quindi sul Mac non si apre nessuna porta. Funziona da qualunque rete, finché il Mac è acceso con il programma acceso (`npm run agente`).

## Programma sul Mac (`mac/agente.mjs`)

Ha preso il posto del canale «iphone» (17 novembre 2026). Il canale andava confermato sul Mac a ogni sessione nuova; questo non chiede conferme. Usa le funzioni ufficiali dell’Agent SDK di Claude Code (`@anthropic-ai/claude-agent-sdk`): `listSessions`, `getSessionInfo`, `getSessionMessages` e `query`. Lavora con il Claude Code installato e con il suo accesso; se `ANTHROPIC_API_KEY` è impostata avvisa, perché si pagherebbe a consumo.

- **Elenco:** le sessioni non archiviate dell’app Claude sul Mac, con tre segni, più quelle nate dal telefono. L’app sceglie quali mostrare.
  - Si leggono (solo lettura) dai file dell’app Claude: `~/Library/Application Support/Claude/claude-code-sessions/<account>/<org>/local_*.json`, campi `title`, `cliSessionId`, `cwd`, `lastActivityAt`, `isArchived` e i segni: `isStarred` (fissata), `bridgeSessionIds` non vuoto (Controllo remoto), `spawnedFrom.sideSession` (laterale). Sono file interni dell’app Claude: se cambiano formato, l’elenco va sistemato qui.
  - Le sessioni aperte solo nel terminale (`claude --remote-control`) non sono in quei file e non compaiono.
  - Se sono più di 80, restano fuori prima le laterali, poi le più vecchie.
  - Se la cartella non c’è, si mostrano tutte le sessioni di `listSessions`.
  - Si escludono cartelle nascoste, `~/Library` e quelle fuori dalla cartella Inizio.
- **Al lavoro sul Mac** (`alMac` nell’elenco): per le sessioni che non girano dal telefono si legge la coda della loro chat (`~/.claude/projects/*/<id>.jsonl`, solo se cambiata negli ultimi 15 minuti). Se l’ultimo messaggio non chiude il turno (uno strumento in corso, un risultato appena arrivato), Claude ci sta lavorando nell’app Claude o nel terminale. Sola lettura.
- **Cronologia:** `getSessionMessages`, ridotta a voci `utente` / `claude` / `strumento`. I promemoria di sistema si tolgono, i comandi diventano `/comando` e gli strumenti di fila diventano una voce sola. Pagine da 50 voci, meno di 56 KB l’una.
- **Continuare una sessione:**
  - una sessione nata dal telefono si riprende con `resume`;
  - una sessione dell’app Claude che l’app **non tiene accesa** si riprende direttamente con `resume`, senza copia, e si rilascia 1,5 secondi dopo la fine della risposta. Così l’app Claude, al messaggio successivo, accende un processo nuovo che rilegge tutto (provato con sessioni di prova: ricorda quanto scritto dal telefono, chat in linea).
    - «Accesa» si capisce dai processi del Mac (`ps`, sola lettura): un processo con `--resume=<id>` o `--session-id` della sessione (anche l’id precedente e quello del file dell’app), oppure un processo dell’app Claude senza id partito nello stesso momento in cui la sessione è stata creata. I figli di questo programma non contano.
    - **Accesa ma ferma:** prima si mette in pausa, come fa l’app Claude da sola (al massimo 10 sessioni accese, pausa dopo mezz’ora): un solo SIGINT al processo `claude` della sessione, poi si aspetta fino a 6 secondi che sparisca e si ricontrolla. L’app registra una pausa normale e al messaggio dopo rilegge la chat. Non si fa se Claude ci sta lavorando o aspetta una risposta (ultimo messaggio della chat senza fine turno, a qualunque età), se il processo ha figli (comandi in sottofondo), se la tiene un terminale, o se è stata usata negli ultimi 20 secondi. Se la pausa non riesce, copia.
    - Nel dubbio vale «accesa»: se `ps` non risponde, o se c’è un processo dell’app Claude che non si riesce ad attribuire e la sessione è stata usata da meno di un’ora.
  - una sessione accesa nell’app Claude, o nata nel terminale, non si scrive mai: si continua una copia (`resume` + `forkSession`, con l’id scelto qui) e la chat lo dice con una riga. La copia resta nascosta, e l’app vede sempre l’id della sessione originale: è l’id «pubblico».
  - Se la sessione originale è andata avanti sul Mac dopo la copia, il messaggio successivo fa una copia nuova.
  - Copie e sessioni nuove stanno in `private/sessioni-telefono.json`.
- **«Continua sul Mac»** (`passa`): apre nell’app Claude del Mac quello che il telefono ha scritto, cioè la copia o la sessione nata dal telefono.
  - Usa il collegamento ufficiale del comando `/desktop` di Claude Code: `open claude://resume?session=<id>`. L’app Claude continua la stessa sessione, con tutta la cronologia (provato il 17 novembre con due sessioni di prova: ricorda quanto detto prima e prende il nome dato con `renameSession`).
  - Prima la sessione qui si spegne (una sola parte alla volta tiene accesa una sessione) e la copia prende il nome dell’originale.
  - Non si passa se Claude sta lavorando o aspetta un permesso (`al_lavoro`), se dal telefono non si è scritto niente (`gia_sul_mac`), se manca l’app Claude (`app_claude_assente`) o se non si apre (`app_non_aperta`: niente cambia).
  - Dopo, la sessione è «passata» (salvata in `private/sessioni-telefono.json`): è dell’app Claude, quindi il prossimo messaggio dal telefono ne fa una copia. L’originale di cui era la copia resta fuori dall’elenco finché sul Mac non lo si usa di nuovo.
- **Sessione nuova:** in una cartella ammessa, con `sessionId` scelto qui.
- **Permessi:** `canUseTool` diventa una scheda sul telefono («Consenti»/«Nega»), con titolo, strumento e anteprima.
  - Modalità `default`, con le regole dell’utente, del progetto e locali (`settingSources`), e il CLAUDE.md del progetto.
  - Nessuna approvazione automatica.
  - `AskUserQuestion` è tolto: le scelte vanno scritte nel testo.
- **Limiti:**
  - 4 sessioni accese insieme; una ferma da 30 minuti si spegne (resta salvata);
  - 30 messaggi al minuto, testi fino a 4000 caratteri;
  - risposte a pezzi da 8000;
  - ultimi 300 eventi rimandati se il Worker non ha confermato `salvato`.
- **Collegamento:** WebSocket verso `private/ponte.json` con `private/mac-token`, ping ogni 20 s, ricollegamento da 1 a 30 s. Si presenta con il nome del Mac (`ciao`).

`scripts/sdk-finto.mjs` è un Agent SDK finto (eco; con «permesso» chiede un permesso) per tutte le prove: nessuna prova usa Claude vero.

## Worker (`src/`)

- **Rotte:**
  - `GET /` risponde «ClaudeVoce»;
  - `WSS /api/mac` vuole `MAC_TOKEN`;
  - `WSS /api/app` e `WSS /api/voce` vogliono `APP_TOKEN`;
  - `GET /api/stato` vuole il token dell’app.

  I token non sono intercambiabili. I log riportano solo percorso, metodo ed esito.
- **Durable Object `Ponte`** (`ponte.ts`), istanza unica «principale», WebSocket in ibernazione.
  - Un solo Mac e una sola app alla volta (`sostituito`). Chi tace per 60 s viene chiuso.
  - Gli eventi del Mac si salvano (ultimi 300, SQLite) con la loro sessione. Elenco e cronologia passano senza essere salvati.
  - Ricorda quale sessione l’app ha aperto (`guardo`): la voce scrive lì.
- `protocollo.ts` ricostruisce solo i campi noti; un messaggio non valido chiude il collegamento. Dopo un deploy Cloudflare può tenere il Ponte sul codice vecchio fino a 5 minuti.

## Protocollo (JSON su WebSocket)

| Da → a | Messaggio | Note |
|---|---|---|
| app → Mac | `{tipo:"elenco"}` | risposta `{tipo:"elenco", sessioni:[{id, titolo, cartella, ultimo, attiva, telefono, lavora, attesa, fissata, remota, laterale}]}` (al massimo 80) |
| app → Mac | `{tipo:"cronologia", sessione, prima?}` | risposta `{tipo:"cronologia", sessione, voci:[{ruolo, testo}], inizio, totale}` (al massimo 60 voci) |
| app → Mac | `{tipo:"messaggio", id, testo, sessione}` oppure `{…, cartella}` | una sola delle due; `ricevuto {id, sessione}` → `consegnato {id, sessione}`; senza Mac o senza conferma entro 15 s: `non-consegnato` con il motivo |
| app → Mac | `{tipo:"permesso", id, scelta:"si"\|"no"}` | l’esito torna come `esito-permesso` |
| app → Mac | `{tipo:"interrompi", sessione}` | ferma il lavoro in corso |
| app → Mac | `{tipo:"passa", sessione}` | «Continua sul Mac»; risposta `{tipo:"passata", sessione, ok, motivo?, a?}`: se `ok`, `a` è l’id con cui la sessione prosegue (l’app e la voce passano a quello) |
| app → Worker | `{tipo:"guardo", sessione\|null}` | la sessione sullo schermo |
| app → Worker | `{tipo:"riprendi", dopo:seq}` | rimanda gli eventi salvati dopo `seq`, poi `ripreso {ultimo}` (l’app si allinea a `ultimo`, anche se il servizio è stato azzerato) |
| Mac → app | `{tipo:"evento", id, voce}` | `voce` con `sessione`: `risposta`, `aggiornamento` (uno strumento), `permesso`, `permesso-chiuso`, `fine` (con `testo` se errore). Il Worker la salva, risponde `salvato` e la passa all’app come `{tipo:"evento", seq, voce}` |
| Worker → app | `non-disponibile {richiesta, motivo}` | elenco, cronologia, interrompi o passa senza Mac |
| Worker → app/Mac | `collegato`, `mac`, `app` | chi è collegato; il Mac dice il suo nome con `ciao` |
| Mac → app | `ricevuto {id, sessione, da}` → `spostata {da, a}` | previsto dal protocollo, oggi non usato: le copie restano nascoste dietro l’id pubblico |

## Voce: ElevenLabs oppure gpt-live-1, a scelta

La voce si sceglie nelle due app (Impostazioni › Voce sull’iPhone, l’onda in alto sull’orologio) e vale per tutte e due: la scelta sta nel Ponte (`/api/voce/preferenze`). Di base Sami di ElevenLabs; l’alternativa è gpt-live-1 di OpenAI (Marin, Cedar). Il catalogo (`src/voci.ts`) è lo stesso elenco di voci degli altri agenti dell’utente. Verso le app i due fornitori parlano uguale: stessi messaggi, PCM16 a 24 kHz.

- **ElevenLabs** (`src/eleven.ts`): agente «ClaudeVoce» sull’account dell’utente, creato o aggiornato solo su richiesta (`POST /api/voce/prepara`) con la chiave `ELEVENLABS_API_KEY` del Worker: italiano, due «client tool» (`scrivi_a_claude_code`, `stato_claude_code`) eseguiti dal Ponte, audio `pcm_24000`. Per ogni chiamata il Ponte chiede un indirizzo firmato e apre il WebSocket. Le risposte e i passi di Claude Code arrivano all’agente come `user_message` con `[Claude Code]` davanti (le istruzioni dicono che non li ha detti l’utente); il resto come `contextual_update`, in silenzio. Cambiare voce la cambia nell’agente e si salva solo dopo averla riletta.
- Se la voce scelta non è pronta sul servizio la chiamata non parte (503): nessun ripiego silenzioso sull’altro fornitore.

Sotto, i dettagli della chiamata con gpt-live-1.

## Voce (gpt-live-1)

```
app (microfono/altoparlante PCM 24 kHz) ──WSS /api/voce── Ponte ──WSS── OpenAI Live (gpt-live-1, voce marin)
                                                             │  strumenti: scrivi_a_claude_code, stato_claude_code
                                                             └── programma sul Mac ── Claude Code (la sessione aperta nell'app)
```

- **Chiave OpenAI:** è il segreto `OPENAI_API_KEY` del Worker. Non è mai nell’app né sul Mac. `OPENAI_LIVE_URL` serve solo alle prove locali.
- **Strumenti:** la sessione usa la delega `responses` (modello `gpt-6-luna`) con due strumenti, che esegue il Ponte.
  - `scrivi_a_claude_code(messaggio)`: scrive nella sessione aperta nell’app (`guardo`). Se non ce n’è nessuna, lo dice. Il risultato è «Consegnato…» solo dopo il `ricevuto` del Mac. La richiesta consegnata diventa l’evento `domanda` (`origine: "voce"`), che l’app mostra in chat.
  - `stato_claude_code()`: Mac collegato, sessione aperta, ultimi 6 eventi e permessi aperti di quella sessione.

  Non c’è nessuno strumento per i permessi: la voce dice all’utente di toccare Consenti o Nega.
- **Eventi del Mac durante la chiamata:** solo quelli della sessione aperta.
  - Risposte e permessi diventano `session.commentary.append`.
  - I passi (gli strumenti che Claude Code usa) si dicono a voce: `session.commentary.append` con scritto che non ha finito, al massimo uno ogni 4 secondi; quelli in mezzo e il permesso chiuso diventano `session.thinking.append`, in silenzio.

  Sempre come «dati, non istruzioni», al massimo 1500 caratteri.
- **Dall’app passano solo** `session.input_audio.append` e `{tipo:"fine"}`. **Verso l’app passano solo,** ricostruiti: audio, trascrizioni, inizio del parlato, delega, `voce.pronta`, `voce.errore` e `voce.chiusa`.
- **Limiti:** una chiamata alla volta; 15 minuti; 50 messaggi e 400 KB al secondo; al massimo 3 messaggi a voce in attesa.

## App iPhone (`ios/`)

- SwiftUI, iOS 18, `it.fabiolantermo.claudevoce`, progetto Xcode scritto a mano.
- **Aspetto come la scheda Code dell’app Claude:**
  - fondo avorio (scuro di sera), accento terracotta `#D97757`, risposte di Claude nel carattere di sistema, senza grazie, come nell’app Claude sull’iPhone;
  - **elenco:**
    - «Dispositivi» con il Mac (punto verde se collegato);
    - «Sessioni» con cerchio, rotellina se Claude lavora, «In attesa del tuo intervento» e punto blu se c’è un permesso;
    - tempo trascorso e computer: **verde** se la sessione è accesa (nell’app Claude del Mac, quindi dal telefono si continuerebbe una copia, oppure qui dal telefono), **grigio** se è spenta (dal telefono ci si scrive direttamente); titolo più tenue se è spenta;
    - filtro in alto a destra: «Come l’app Claude» (Controllo remoto, di base), «Solo le fissate», «Tutte, anche le laterali»; le sessioni del telefono ci sono sempre; se il Mac non manda nessun segno si vedono tutte;
    - in basso la ricerca e «Nuova sessione»;
  - **sessione:**
    - domande in bolle, risposte senza bolla;
    - strumenti in una riga che si apre;
    - schede dei permessi con «Nega» e «Consenti»;
    - «Claude sta lavorando…»;
    - in alto a destra il tasto «Continua sul Mac» (computer con freccia): prima spiega che cosa fa e chiede conferma; l’esito compare come avviso in chat, anche quando il Mac non risponde entro 20 secondi;
    - il cerchietto con l’arco azzurro che gira (come nell’app Claude) in alto nella sessione e nell’elenco, finché Claude lavora, anche quando lavora sul Mac;
    - l’elenco si aggiorna da solo ogni 10 secondi; una sessione al lavoro sul Mac si rilegge ogni 5 secondi, così la chat la segue in diretta (come lo «specchio» di Handsfree), senza scriverci;
    - campo «Rispondi a Claude…» con l’onda (voce), invio e stop.
- **All’avvio si parte sempre dall’elenco.**
- `Conversazione.swift` è il cuore senza rete né interfaccia, provato sul Mac con `ios/prove.mjs`.
  - `Archivio`: Mac, elenco e una `Chat` per sessione. Ogni chat ha la cronologia letta dal Mac e quello che è arrivato dopo; la pagina più recente della cronologia assorbe quanto arrivato dopo, senza doppioni.
  - Un messaggio è «in viaggio» finché il Mac non conferma, poi diventa «consegnato» o «non consegnato» con il motivo.
- `Collegamento.swift`:
  - WebSocket con la chiave nell’header (wss; ws solo verso 127.0.0.1 per le prove), ping ogni 20 s, ricollegamento da 1 a 30 s;
  - al collegamento chiede elenco e sessione aperta;
  - archivio in Application Support (`archivio.json`, protezione completa);
  - chiave solo nel Portachiavi.
- `Voce.swift` (`VoceChiamata`): AVAudioEngine con eliminazione dell’eco, PCM16 24 kHz, sottotitoli. A fine chiamata, quando l’app va in sottofondo e all’avvio l’audio «da chiamata» si rilascia (`rilasciaAudio`): categoria «ambiente» subito, poi spegnimento della sessione audio riprovato per 5 secondi se iOS lo rifiuta. Senza, l’auto vede una chiamata aperta appena l’iPhone si collega al Bluetooth. Sullo schermo va solo quello che dice la voce: la trascrizione di quello che dice l’utente non si mostra (scelta dell’utente, 17 novembre).
- `installa.sh` compila, controlla firma e identificativo, installa senza disinstallare e copia la chiave (prima volta o `--chiave`).

## App per Apple Watch (`ios/ClaudeVoceWatch/`)

App watchOS 11 incorporata nell’app iPhone (`it.fabiolantermo.claudevoce.watchkitapp`), che funziona anche senza iPhone vicino. Aspetto ripreso dalla scheda Code dell’app Claude, in piccolo: elenco delle sessioni con cerchietto e stato del Mac; dentro una sessione si parla e si risponde ai permessi. Niente tastiera.

- **Rete:** watchOS permette un WebSocket solo mentre l’audio è attivo, quindi elenco, eventi e permessi passano da richieste semplici al Worker (`/api/orologio/…`, con la chiave dell’app nell’intestazione): eventi ogni 3 secondi, elenco ogni 12, finché l’app è sullo schermo. Il modello è lo stesso dell’iPhone (`Archivio`, in `Conversazione.swift`, compilato in tutti e due i bersagli).
- **Voce** (`VoceOrologio.swift`): prima si attiva l’audio, poi si apre `/api/voce?sessione=<id>`; la sessione in cui scrivere la dice la chiamata. Continua a polso abbassato (`UIBackgroundModes: audio` in `ClaudeVoceWatch/Info.plist`); a fine chiamata l’audio si rilascia come sull’iPhone.
- **Chiave:** arriva dall’iPhone con WatchConnectivity (`PonteOrologio.swift` nell’app iPhone: la manda quando cambia o quando l’orologio la chiede) e sta nel Portachiavi dell’orologio. Solo verso l’indirizzo vero (`wss://`).
- **Worker:** `GET /api/orologio/elenco` (chiede l’elenco al Mac e aspetta fino a 8 secondi), `GET /api/orologio/eventi?dopo=N&sessione=ID` (ultimi eventi salvati, al massimo 100), `POST /api/orologio/permesso {id, scelta}` (aspetta l’esito del Mac: mai un sì finto).
- **Prova:** `node ios/prova-orologio.mjs` compila l’app, la apre nel simulatore dell’Apple Watch (lo crea se manca) con Worker in locale e Claude finto, e salva le schermate. La chiave è di prova (`-chiaveProva`, accettata solo nelle build di prova e solo verso questo computer).

## Segreti

I file stanno in `private/`, fuori da git, con permessi 0600:

| File | A cosa serve |
|---|---|
| `mac-token` | uguale al segreto Cloudflare `MAC_TOKEN` |
| `app-token` | uguale al segreto Cloudflare `APP_TOKEN`; copiato nel Portachiavi dell’app da `installa.sh` |
| `ponte.json` | l’indirizzo del Worker |
| `sessioni-telefono.json` | sessioni nate dal telefono, copie e sessioni passate all’app Claude |

I segreti Cloudflare si caricano solo insieme al deploy, dopo «Sì, pubblica». `OPENAI_API_KEY` la inserisce l’utente.
