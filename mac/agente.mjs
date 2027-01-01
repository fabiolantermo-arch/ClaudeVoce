#!/usr/bin/env node
// Il programma di ClaudeVoce sul Mac: fa vedere all'app tutte le sessioni di Claude Code salvate sul Mac (anche quelle
// aperte nell'app Claude o nel terminale), con la loro cronologia, e le fa continuare dal telefono.
//
// Usa le funzioni ufficiali dell'Agent SDK di Claude Code (listSessions, getSessionMessages, query): niente file letti
// a mano e nessuna conferma da dare sul Mac. Gira con il Claude Code installato e con il suo accesso (l'abbonamento).
//
// Regole:
//  - in una sessione dell'app Claude si scrive direttamente solo se l'app non la tiene accesa (se è accesa ma ferma la
//    si mette prima in pausa; se è occupata il messaggio aspetta che si liberi); la copia resta per i casi rari;
//  - l'elenco ha le sessioni dell'app Claude, con fissata / Controllo remoto / laterale (l'app filtra: di base come l'app Claude, cioè quelle col Controllo remoto),
//    più quelle nate dal telefono;
//  - una sessione nata qui (dal telefono) si continua direttamente; una sessione nata altrove (app Claude, terminale)
//    non si tocca mai: si continua una sua COPIA, con tutta la cronologia (forkSession), così due programmi non
//    scrivono mai nello stesso file. Nell'app resta la stessa voce dell'elenco;
//  - ogni permesso lo decide l'utente dal telefono (Consenti/Nega): qui non si approva niente da soli e la modalità dei permessi
//    resta quella normale di Claude Code, con le regole già salvate dall'utente;
//  - il collegamento lo apre il Mac verso il Worker «claudevoce» (private/ponte.json + private/mac-token): sul Mac non
//    si apre nessuna porta.
//
//   node mac/agente.mjs         (oppure: npm run agente)
import WebSocket from 'ws';
import { execFile, execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LIMITI = {
  testoIn: 4000,          // un messaggio dal telefono
  testoOut: 8000,         // un evento verso il telefono (le risposte lunghe vanno a pezzi)
  campo: 4000,            // descrizione e anteprima di un permesso
  titolo: 160,
  attesaMacOgniMs: 3000,  // ogni quanto si riguarda se una sessione occupata sul Mac si è liberata
  attesaMacMs: 10 * 60000, // quanto si aspetta al massimo, poi il messaggio in attesa si scarta (e lo si dice)
  compitoMutoMs: 30 * 60000, // un lavoro in sottofondo che non dà segni da mezz'ora si considera finito
  dopoCompitoMs: 20000,   // finito l'ultimo lavoro in sottofondo, se Claude non riparte entro questo tempo la sessione è ferma
  passoSottoMs: 20000,    // un avanzamento dei lavori in sottofondo al massimo ogni 20 secondi
  direttaMs: 1500,        // una sessione scritta direttamente si rilascia poco dopo la fine della risposta
  passaggioMs: 15000,     // dopo una risposta, se il telefono tace, la chat scritta dal telefono passa da sola all'app Claude del Mac
  ignotaMs: 2 * 60000,    // con un processo dell'app Claude non riconosciuto: le sessioni usate da meno di 2 minuti si considerano accese
                          // (prima un'ora: ogni messaggio dal telefono finiva in una copia, poi passata all'app Claude come doppione, 31 dicembre 2026)
  sessioni: 80,           // voci dell'elenco
  vociPagina: 50,         // voci di una pagina di cronologia
  testoCronologia: 3000,
  byteRisposta: 56 * 1024, // il Worker accetta messaggi fino a 64 KB
  messaggiAlMinuto: 30,
  eventiTenuti: 300,
  sessioniVive: 4,        // sessioni di Claude Code accese insieme
  inattivaMs: 30 * 60000, // una sessione ferma da mezz'ora si spegne (resta salvata e si riprende)
  recenteMs: 5 * 60000,   // una sessione toccata da meno di 5 minuti è «attiva»
  pingMs: 20000,
  attesaMaxMs: 30000,
};
const ID_SESSIONE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_MESSAGGIO = /^[A-Za-z0-9_-]{1,64}$/;
const ID_PERMESSO = /^[a-km-z]{5}$/;
const LETTERE = 'abcdefghijkmnopqrstuvwxyz';
// Le modalità dei permessi che si scelgono dal telefono, come nell'app Claude del Mac: chiedi sempre, accetta le
// modifiche ai file, pianifica, automatica, ignora i permessi. L'ultima (bypassPermissions) l'ha chiesta l'utente il
// 2 dicembre 2026 («E anche ignora abilitazioni»): la sceglie solo lui dall'app, sessione per sessione, mai il programma
// da solo. Claude Code la accetta solo in una sessione avviata apposta (allowDangerouslySkipPermissions).
export const MODI = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
export const MODELLI = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
// L'impegno (quanto ragiona il modello), come nell'app Claude del Mac. '' = quello della sessione sul Mac, o il predefinito.
export const IMPEGNI = ['low', 'medium', 'high', 'xhigh'];
// Senza una scelta dal telefono e senza un valore nell'app Claude si parte da questi (i più usati dall'utente sul Mac):
// nelle app non c'è più la voce «predefinito» (utente, 2 dicembre 2026: «non hanno senso»).
export const BASE = { modo: 'auto', modello: 'claude-opus-5-5', impegno: 'medium' };   // modo: «auto» in tutte le chat senza una scelta (utente, 3 dicembre 2026)
const ISTRUZIONI = [
  'L’utente ti scrive dall’app ClaudeVoce sul telefono, a volte dettando a voce: non vede il terminale.',
  'Rispondi in italiano semplice e breve, adatto anche a essere letto ad alta voce: niente tabelle, e blocchi di codice solo se servono davvero.',
  'Se devi fargli scegliere, scrivi le opzioni nel testo, numerate. I permessi li dà lui dal telefono.',
  // Chi ascolta a voce sente solo il testo che scrivi: mentre usi gli strumenti c'è silenzio (segnalato dall'utente).
  'Spesso ti ascolta a voce e finché non scrivi testo sente solo silenzio: prima di usare strumenti scrivi una riga su che cosa stai per fare; se il lavoro dura più di mezzo minuto, ogni tanto scrivi una riga di avanzamento; chiudi con una risposta breve.',
].join(' ');

const taglia = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;
const unaRiga = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// --- cartelle ammesse ------------------------------------------------------------------------------------------------
// Solo cartelle vere dentro la cartella Inizio, non nascoste e non di sistema (Library, file temporanei).
// L'avviso per l'app quando Claude Code finisce con un errore: una frase chiara, mai il codice tecnico (prima diceva
// «errore (success)» quando era scaduto l'accesso di Claude Code sul Mac).
export function testoErrore(m = {}) {
  const testo = String(m.result ?? '') + ' ' + (Array.isArray(m.errors) ? m.errors.join(' ') : '');
  if (/authenticat|auth login|oauth|log ?in|401|unauthori[sz]ed|credential/i.test(testo)) return 'Sul Mac è scaduto l’accesso di Claude Code: va rifatto nel Terminale con «claude auth login». Il messaggio non è stato eseguito.';
  if (/rate.?limit|usage limit|limit reached|429|quota/i.test(testo)) return 'Claude Code ha raggiunto il limite di utilizzo: riprova più tardi.';
  if (/overloaded|529|503|unavailable/i.test(testo)) return 'Il servizio di Claude è sovraccarico: riprova tra poco.';
  if (m.subtype === 'error_max_turns') return 'Claude Code si è fermato: ha fatto troppi passaggi senza finire.';
  if (m.subtype === 'error_max_budget_usd') return 'Claude Code si è fermato: raggiunto il limite di spesa.';
  if (m.subtype === 'error_during_execution') return 'Claude Code si è fermato per un errore durante il lavoro.';
  return 'Claude Code si è fermato con un errore.';
}

export function cartellaAmmessa(cartella, home = os.homedir()) {
  if (typeof cartella !== 'string' || !path.isAbsolute(cartella)) return false;
  let vera, casa;
  try { vera = realpathSync(cartella); casa = realpathSync(home); if (!statSync(vera).isDirectory()) return false; } catch { return false; }
  const relativa = path.relative(casa, vera);
  if (!relativa || relativa.startsWith('..') || path.isAbsolute(relativa)) return false;
  const pezzi = relativa.split(path.sep);
  if (pezzi.some((p) => p.startsWith('.'))) return false;
  // Library resta fuori, tranne le cartelle di lavoro che l'app Claude crea per le sessioni senza progetto
  // (Library/Application Support/Claude/scratch-workspaces/…): sono sessioni dell'utente come le altre.
  if (pezzi[0] === 'Library') return pezzi.length > 4 && pezzi.slice(0, 4).join('/') === 'Library/Application Support/Claude/scratch-workspaces';
  return true;
}

// --- cronologia ------------------------------------------------------------------------------------------------------
// Il testo che l'utente ha scritto, senza le parti che Claude Code aggiunge da sé (promemoria di sistema, comandi locali).
export function pulisciUtente(testo) {
  let t = String(testo ?? '');
  const comando = t.match(/<command-name>\s*([^<]+?)\s*<\/command-name>/);
  if (comando) {
    const argomenti = t.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim();
    return ('/' + comando[1].replace(/^\/+/, '') + (argomenti ? ' ' + argomenti : '')).trim();
  }
  t = t.replace(/<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr)>[\s\S]*?<\/\1>/g, ' ');
  t = t.replace(/<\/?[a-z][a-z-]*(\s[^>]*)?>/g, ' ');
  return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function riassunto(nome, input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const file = (p) => path.basename(String(p ?? ''));
  let dettaglio = '';
  if (nome === 'Bash') dettaglio = unaRiga(i.description) || unaRiga(i.command);
  else if (['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(nome)) dettaglio = file(i.file_path ?? i.notebook_path);
  else if (nome === 'Grep' || nome === 'Glob') dettaglio = unaRiga(i.pattern);
  else if (nome === 'WebFetch') dettaglio = unaRiga(i.url);
  else if (nome === 'WebSearch') dettaglio = unaRiga(i.query);
  else if (nome === 'Task' || nome === 'Agent') dettaglio = unaRiga(i.description);
  else if (nome === 'TodoWrite') dettaglio = 'lista delle cose da fare';
  return taglia(dettaglio ? `${nome}: ${dettaglio}` : nome, 200);
}

// Dai messaggi della sessione (getSessionMessages) alle voci che l'app mostra. Gli strumenti di fila diventano una voce sola.
export function vociDa(messaggi) {
  const voci = [];
  const strumento = (riga) => {
    const ultima = voci.at(-1);
    if (ultima?.ruolo === 'strumento') {
      ultima.righe.push(riga);
      const n = ultima.righe.length;
      ultima.testo = n <= 8 ? ultima.righe.join('\n') : ultima.righe.slice(0, 8).join('\n') + `\n… e altri ${n - 8}`;
    } else voci.push({ ruolo: 'strumento', testo: riga, righe: [riga] });
  };
  for (const m of messaggi ?? []) {
    if (m?.parent_tool_use_id) continue;   // lavoro dei sotto-agenti
    const contenuto = m?.message?.content;
    if (m?.type === 'user') {
      const testo = typeof contenuto === 'string' ? contenuto
        : Array.isArray(contenuto) ? contenuto.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '';
      const pulito = pulisciUtente(testo);
      if (pulito) voci.push({ ruolo: 'utente', testo: taglia(pulito, LIMITI.testoCronologia) });
    } else if (m?.type === 'assistant' && Array.isArray(contenuto)) {
      for (const b of contenuto) {
        if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) voci.push({ ruolo: 'claude', testo: taglia(b.text.trim(), LIMITI.testoCronologia) });
        else if (b?.type === 'tool_use') strumento(riassunto(b.name, b.input));
      }
    }
  }
  return voci.map(({ ruolo, testo }) => ({ ruolo, testo }));
}

// Una pagina di cronologia: le voci prima di «prima» (le ultime, se manca), che stiano in un messaggio solo.
export function pagina(voci, prima) {
  const totale = voci.length, fine = Math.min(prima ?? totale, totale);
  let inizio = Math.max(0, fine - LIMITI.vociPagina), scelte = voci.slice(inizio, fine);
  while (scelte.length > 1 && JSON.stringify(scelte).length > LIMITI.byteRisposta - 2000) { scelte.shift(); inizio++; }
  return { voci: scelte, inizio, totale };
}

// --- coda dei messaggi per una sessione viva (l'ingresso in streaming dell'SDK) ------------------------------------
export class Coda {
  valori = []; attese = []; finita = false;
  metti(v) { if (this.finita) return; const a = this.attese.shift(); if (a) a({ value: v, done: false }); else this.valori.push(v); }
  fine() { this.finita = true; for (const a of this.attese.splice(0)) a({ value: undefined, done: true }); }
  [Symbol.asyncIterator]() {
    return { next: () => this.valori.length ? Promise.resolve({ value: this.valori.shift(), done: false })
      : this.finita ? Promise.resolve({ value: undefined, done: true }) : new Promise((ok) => this.attese.push(ok)) };
  }
}

// --- le sessioni dell'app Claude --------------------------------------------------------------------------------------
// L'app Claude sul Mac salva ogni sessione del suo riquadro Code in un file (…/Claude/claude-code-sessions/<account>/
// <organizzazione>/local_*.json): titolo, fissata (isStarred), archiviata, collegata al Controllo remoto
// (bridgeSessionIds), chat laterale (spawnedFrom.sideSession) e l'id della sessione di Claude Code. Si leggono soltanto.
// null se la cartella non c'è (allora l'elenco mostra tutte le sessioni di Claude Code).
export const CARTELLA_APP = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
// Le esecuzioni di un'attività programmata dell'app Claude (stesso scheduledTaskId): in elenco basta la più recente,
// altrimenti decine di ripetizioni («iPhone Duo su Vinted» ogni due ore) riempiono l'elenco e le chat vere restano
// fuori (utente, 22 dicembre 2026: «non vedo tutte le chat attive»). Restano sempre le fissate e quelle in tenere
// (accese o usate dal telefono).
export function ripetizioniNascoste(sessioni, tenere = new Set()) {
  const ultima = new Map();
  for (const s of sessioni) if (s.programmata && !(ultima.get(s.programmata)?.ultimo >= s.ultimo)) ultima.set(s.programmata, s);
  return new Set(sessioni.filter((s) => s.programmata && ultima.get(s.programmata) !== s && !s.fissata && !tenere.has(s.id)).map((s) => s.id));
}

export function leggiSessioniApp(cartella = CARTELLA_APP) {
  if (!existsSync(cartella)) return null;
  const trovate = new Map(), archiviate = new Set();
  const sotto = (d) => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  for (const account of sotto(cartella)) {
    if (!account.isDirectory()) continue;
    for (const org of sotto(path.join(cartella, account.name))) {
      if (!org.isDirectory()) continue;
      const dir = path.join(cartella, account.name, org.name);
      for (const f of sotto(dir)) {
        if (!f.isFile() || !/^local_[0-9a-f-]+\.json$/.test(f.name)) continue;
        try {
          const d = JSON.parse(readFileSync(path.join(dir, f.name), 'utf8'));
          if (d.isArchived === true && ID_SESSIONE.test(String(d.cliSessionId))) archiviate.add(d.cliSessionId);
          if (d.isArchived === true || !ID_SESSIONE.test(String(d.cliSessionId)) || typeof d.cwd !== 'string') continue;
          // creata e altriId servono solo a capire se l'app Claude tiene accesa la sessione (accesaNellAppClaude).
          const locale = f.name.slice(6, -5);
          const s = {
            id: d.cliSessionId, titolo: unaRiga(d.title), cwd: d.cwd, ultimo: Number(d.lastActivityAt) || 0,
            fissata: d.isStarred === true, remota: Array.isArray(d.bridgeSessionIds) && d.bridgeSessionIds.length > 0,
            laterale: d.spawnedFrom?.sideSession === true, programmata: typeof d.scheduledTaskId === 'string' ? d.scheduledTaskId.slice(0, 100) : '', creata: Number(d.createdAt) || 0, modello: typeof d.model === 'string' ? d.model : '', impegno: typeof d.effort === 'string' ? d.effort : '',
            altriId: [...new Set([d.lastAssistantCliSessionId, locale].filter((x) => ID_SESSIONE.test(String(x)) && x !== d.cliSessionId))],
          };
          const prima = trovate.get(s.id);
          if (!prima || s.ultimo > prima.ultimo) trovate.set(s.id, s);
        } catch {}
      }
    }
  }
  // Le archiviate non sono nell'elenco, ma si sa quali sono: una sessione archiviata sul Mac non deve tornare
  // nell'elenco del telefono per un'altra strada (proprietà nascosta: l'elenco resta un semplice elenco).
  const elenco = [...trovate.values()];
  for (const id of trovate.keys()) archiviate.delete(id);
  Object.defineProperty(elenco, 'archiviate', { value: archiviate, enumerable: false });
  return elenco;
}

// --- l'app Claude tiene accesa la sessione? -----------------------------------------------------------------------------
// Regola di Claude Code: in una sessione scrive un solo programma alla volta. L'app Claude accende un processo `claude`
// per ogni sessione che si usa e lo spegne da sola dopo un po' di inattività. Finché quel processo è acceso tiene la
// conversazione in memoria, e quello che un altro scrive nel file finisce su un ramo morto; quando è spento, al messaggio
// successivo l'app ne accende uno nuovo che rilegge tutto (provato il 17 novembre 2026 con sessioni di prova). Quindi:
// sessione spenta → il telefono può scriverci direttamente; sessione accesa → serve la copia.
//
// I processi si leggono con `ps` (sola lettura). Quelli dell'app Claude hanno l'id negli argomenti (`--resume=<id>`),
// tranne il primo processo di una sessione nata nell'app, che si riconosce perché parte nello stesso secondo in cui è
// stata creata la sessione. I figli di questo programma (le sessioni accese dal telefono) non contano.
export function leggiProcessi(testoPs, mioPid = process.pid) {
  const lista = [], figli = new Map();
  for (const riga of String(testoPs).split('\n')) {
    const m = riga.match(/^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/);
    if (!m) continue;
    figli.set(Number(m[2]), (figli.get(Number(m[2])) ?? 0) + 1);
    if (Number(m[2]) === mioPid) continue;
    const comando = m[4];
    const id = (comando.match(/--(?:resume|session-id)[= ]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/) ?? [])[1] ?? null;
    const appClaude = /\/claude\.app\/Contents\/MacOS\/claude(\s|$)/.test(comando);
    if (!id && !appClaude) continue;
    // aiutante: il piccolo programma con cui l'app Claude avvia `claude` (il processo vero è suo figlio).
    lista.push({ pid: Number(m[1]), avvio: Date.parse(m[3]) || 0, id, appClaude, aiutante: /\/Helpers\/disclaimer\s/.test(comando) });
  }
  for (const p of lista) p.figli = figli.get(p.pid) ?? 0;
  return lista;
}
export function processiDelMac() {
  try {
    return leggiProcessi(execFileSync('/bin/ps', ['-Ao', 'pid=,ppid=,lstart=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 5000, env: { ...process.env, LC_ALL: 'C' } }));
  } catch { return null; }
}
// sessione: una voce di leggiSessioniApp (id, altriId, creata, ultimo); tutte: l'elenco intero; processi: da
// processiDelMac(). Nel dubbio risponde «accesa»: una copia in più non rovina niente, una scrittura doppia sì.
const diQuesta = (p, x) => (p.id ? [x.id, ...(x.altriId ?? [])].includes(p.id) : p.appClaude && x.creata > 0 && Math.abs(p.avvio - x.creata) <= 5000);
export function accesaNellAppClaude(sessione, tutte = [], processi = processiDelMac(), adesso = Date.now(), { importata = false } = {}) {
  if (!Array.isArray(processi)) return true;
  if (processi.some((p) => diQuesta(p, sessione))) return true;
  // Un processo dell'app Claude che non si riesce ad attribuire a nessuna sessione (per esempio dopo un /clear, che
  // cambia l'id): per prudenza, le sessioni usate da poco si considerano accese.
  // Non vale per una sessione che l'app Claude ha aperto col collegamento «Continua sul Mac»: quella la riprende sempre
  // per nome, quindi un processo senza nome non può essere lei (prima LOOI finiva in una copia ogni volta: 2 dicembre 2026).
  if (importata) return false;
  const ignoti = processi.some((p) => p.appClaude && !tutte.some((x) => diQuesta(p, x)) && !diQuesta(p, sessione));
  return ignoti && adesso - (sessione.ultimo || 0) < LIMITI.ignotaMs;
}

// --- mettere in pausa una sessione accesa nell'app Claude ---------------------------------------------------------------
// L'app Claude mette da sola in pausa le sessioni (al massimo 10 accese, e dopo mezz'ora ferme), e quando le riprende
// rilegge la chat dal file. Qui si fa la stessa cosa, per poterci scrivere dal telefono senza copia: al processo
// `claude` della sessione si manda il segnale di interruzione (SIGINT, come Ctrl-C). Provato il 17 novembre 2026: il
// processo esce, l'app registra una pausa normale («query iterator completed», nessun errore) e al messaggio dopo
// riparte rileggendo tutto. Mai un segnale più forte.
// Si fa solo se è sicuro: il processo è dell'app Claude e uno solo, Claude non sta lavorando né aspetta una risposta
// in quella sessione, non ci sono comandi in sottofondo (figli del processo), e l'ultima attività non è di pochi
// secondi fa. Altrimenti niente pausa: il telefono continua una copia. Restituisce il processo da fermare, o null.
export function daMettereInPausa(sessione, processi, opzioni = {}) { return sceltaPausa(sessione, processi, opzioni).pid ?? null; }
// Lo stesso, con il motivo quando non si può: «occupata» e «recente» passano da sole (basta aspettare), le altre no.
export function sceltaPausa(sessione, processi, { occupata = false, adesso = Date.now() } = {}) {
  if (!Array.isArray(processi)) return { motivo: 'processi_illeggibili' };
  const suoi = processi.filter((p) => diQuesta(p, sessione));
  if (!suoi.length) return { motivo: 'spenta' };
  if (suoi.some((p) => !p.appClaude)) return { motivo: 'non_app' };                       // tenuta da un terminale o da un altro programma
  const veri = suoi.filter((p) => !p.aiutante);
  if (veri.length !== 1) return { motivo: 'processi_strani' };
  // Prima «occupata»: mentre Claude lavora ha quasi sempre un comando in corso (un processo figlio), e si deve
  // aspettare, non fare una copia (successo il 2 dicembre 2026: una richiesta a voce finita in una copia).
  if (occupata) return { motivo: 'occupata' };                                            // al lavoro, o in attesa di una risposta
  if (adesso - (sessione.ultimo || 0) < 20000) return { motivo: 'recente' };              // appena usata
  if (veri[0].figli > 0) return { motivo: 'sottofondo' };                                 // ferma, ma con comandi in sottofondo: non si tocca
  return { pid: veri[0].pid };
}
export async function pausaNellAppClaude(sessione, { occupata = () => false, leggi = processiDelMac, segnale = (pid) => process.kill(pid, 'SIGINT'), attesaMs = 6000, adesso = () => Date.now() } = {}) {
  // Risponde { ok: true } oppure { ok: false, motivo }.
  const scelta = sceltaPausa(sessione, leggi(), { occupata: occupata(sessione.id), adesso: adesso() });
  if (!scelta.pid) return { ok: false, motivo: scelta.motivo };
  try { segnale(scelta.pid); } catch { return { ok: false, motivo: 'segnale_fallito' }; }
  for (let t = 0; t < attesaMs; t += 300) {
    await new Promise((ok) => setTimeout(ok, 300));
    const ora = leggi();
    if (Array.isArray(ora) && !ora.some((p) => diQuesta(p, sessione))) return { ok: true };
  }
  return { ok: false, motivo: 'non_si_e_spenta' };
}

// Claude sta lavorando a una sessione sul Mac (app Claude o terminale)? Lo dice la fine della sua chat, che Claude Code
// scrive mentre lavora: se l'ultimo messaggio non chiude il turno (uno strumento in corso, un risultato appena
// arrivato) e il file è cambiato da poco, il turno è in corso. Si legge solo la coda del file, e solo se è recente.
export const CARTELLA_CHAT = path.join(os.homedir(), '.claude', 'projects');
const FINE_TURNO = new Set(['end_turn', 'stop_sequence', 'max_tokens', 'refusal', 'pause_turn']);
export function alLavoroSulMac(id, opzioni = {}) { return statoSulMac(id, opzioni).lavora; }
// Lo stesso, con in più il passo in corso: l'ultimo strumento che Claude sta usando in quella sessione (una riga, come
// negli avanzamenti), per far vedere sul telefono che cosa sta facendo il Mac. { lavora, passo }.
export function statoSulMac(id, { cartella = CARTELLA_CHAT, adesso = Date.now(), recenteMs = 15 * 60000 } = {}) {
  const fermo = { lavora: false, passo: '' };
  if (!ID_SESSIONE.test(String(id))) return fermo;
  let file;
  try {
    for (const d of readdirSync(cartella, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const f = path.join(cartella, d.name, id + '.jsonl');
      if (existsSync(f)) { file = f; break; }
    }
  } catch { return fermo; }
  if (!file) return fermo;
  try {
    const { size, mtimeMs } = statSync(file);
    if (adesso - mtimeMs > recenteMs) return fermo;
    const n = Math.min(size, 256 * 1024), buf = Buffer.alloc(n), fd = openSync(file, 'r');
    try { readSync(fd, buf, 0, n, size - n); } finally { closeSync(fd); }
    const righe = buf.toString('utf8').split('\n');
    let lavora = null, passo = '';
    for (let i = righe.length - 1; i >= (n < size ? 1 : 0); i--) {
      let d; try { d = JSON.parse(righe[i]); } catch { continue; }
      if ((d.type !== 'user' && d.type !== 'assistant') || d.isSidechain || d.isMeta) continue;
      const c = d.message?.content;
      if (lavora === null) {
        if (d.type === 'assistant') lavora = !FINE_TURNO.has(d.message?.stop_reason);
        else {
          // Un turno interrotto dall'utente è finito.
          const testo = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b?.text ?? '').join('') : '';
          lavora = !/^\[Request interrupted/.test(testo.trim());
          // Un messaggio (o un avviso di lavoro finito) a cui Claude non ha dato seguito per tre minuti non è lavoro in
          // corso: la sessione era spenta o è stata chiusa lì. Prima il telefono diceva «sta lavorando» per un quarto
          // d'ora (LOOI, 2 dicembre 2026). Non vale per il risultato di uno strumento: un comando lungo può tacere.
          const diStrumento = Array.isArray(c) && c.some((b) => b?.type === 'tool_result');
          if (lavora && !diStrumento && adesso - mtimeMs > 3 * 60000) lavora = false;
        }
        if (!lavora) return fermo;
      }
      // Il passo: l'ultimo strumento chiamato in questo turno. Ci si ferma alla domanda dell'utente che l'ha aperto.
      if (d.type === 'assistant' && Array.isArray(c)) {
        const strumento = [...c].reverse().find((b) => b?.type === 'tool_use');
        if (strumento) { passo = taglia(riassunto(strumento.name, strumento.input), 200); break; }
      } else if (d.type === 'user' && !(Array.isArray(c) && c.some((b) => b?.type === 'tool_result'))) break;
    }
    return lavora ? { lavora: true, passo } : fermo;
  } catch {}
  return fermo;
}

// Apre una sessione di Claude Code nell'app Claude del Mac, con lo stesso collegamento che usa il comando «/desktop» di
// Claude Code (claude://resume?session=…). L'app la continua da lì, con tutta la cronologia.
// Con sfondo (il passaggio automatico) l'app Claude non viene portata davanti: chi è al Mac non viene interrotto.
export function apriNellAppClaude(id, { sfondo = false } = {}) {
  return new Promise((ok) => {
    if (!ID_SESSIONE.test(String(id))) { ok(false); return; }
    execFile('/usr/bin/open', [...(sfondo ? ['-g'] : []), 'claude://resume?session=' + id], { timeout: 10000 }, (errore) => ok(!errore));
  });
}

// --- il cuore: senza rete, si prova con un SDK finto ----------------------------------------------------------------
// Ogni sessione ha un id «pubblico», quello che vede l'app: una sessione fissata resta sempre la stessa voce
// dell'elenco, anche quando dal telefono si continua la sua copia.
export function creaAgente({ sdk, manda, log = () => {}, fileTelefono, home = os.homedir(), adesso = () => Date.now(), sessioniApp = () => leggiSessioniApp(), apriNellApp = apriNellAppClaude, sulMac = (id) => statoSulMac(id), accesa, pausa }) {
  // L'app Claude tiene accesa la sessione? Per l'elenco i processi del Mac si rileggono al massimo ogni 3 secondi;
  // prima di scriverci (fresco) si rileggono sempre.
  let processi = { quando: -Infinity, lista: null };
  accesa ??= (sessione, tutte, fresco = false) => {
    if (fresco || adesso() - processi.quando > 3000) processi = { quando: adesso(), lista: processiDelMac() };
    return accesaNellAppClaude(sessione, tutte, processi.lista, adesso(), { importata: passate.has(sessione.id) });
  };
  // Per la pausa «occupata» vale anche se la chat è ferma da tanto: una sessione che aspetta un permesso sul Mac non
  // si interrompe mai.
  pausa ??= (sessione) => pausaNellAppClaude(sessione, { occupata: (id) => alLavoroSulMac(id, { recenteMs: Infinity }), adesso });
  // Messaggi per una sessione che sul Mac è occupata (Claude ci sta lavorando, o è stata appena usata): invece di
  // farne una copia si aspetta che si liberi, e poi si scrive nella sessione vera. Così telefono e Mac restano sulla
  // stessa conversazione senza dover fare niente (utente, 2 dicembre 2026). id pubblico → { messaggi, da }.
  const inAttesa = new Map();
  let controlloAttese = null, controllando = false;
  const vive = new Map();        // id pubblico → { id (quello vero in Claude Code), pubblico, cwd, coda, abort, q, lavora, usata }
  const permessi = new Map();    // id del permesso → { sessione (pubblico), chiudi(si, motivo) }
  const eventi = [];
  let ultimoEvento = 0, inviaEvento = () => {};
  const arrivi = [];
  const nuove = new Set();       // sessioni nate dal telefono
  const copie = new Map();       // sessione nata altrove → la copia che il telefono continua
  // Sessioni passate all'app Claude del Mac con «Continua sul Mac»: id → { da (la sessione di cui era la copia), titolo,
  // quando }. Da quel momento sono dell'app Claude, che le tiene accese: il telefono non ci scrive più direttamente.
  const passate = new Map();
  // Modalità dei permessi, modello e impegno scelti dal telefono, per sessione: id → { modo?, modello?, impegno? }. Senza
  // scelta: «chiedi sempre», e modello e impegno che la sessione ha nell'app Claude (o quelli predefiniti del Mac).
  const scelte = new Map();
  try {
    const r = JSON.parse(readFileSync(fileTelefono, 'utf8'));
    for (const [x, y] of Object.entries(r.scelte ?? {})) {
      if (!ID_SESSIONE.test(x) || !y || typeof y !== 'object') continue;
      const v = { ...(MODI.includes(y.modo) ? { modo: y.modo } : {}), ...(MODELLI.includes(y.modello) ? { modello: y.modello } : {}), ...(IMPEGNI.includes(y.impegno) ? { impegno: y.impegno } : {}) };
      if (v.modo || v.modello || v.impegno) scelte.set(x, v);
    }
    for (const id of r.nuove ?? []) if (ID_SESSIONE.test(id)) nuove.add(id);
    for (const [x, y] of Object.entries(r.copie ?? {})) if (ID_SESSIONE.test(x) && ID_SESSIONE.test(y)) copie.set(x, y);
    for (const [y, p] of Object.entries(r.passate ?? {})) {
      if (ID_SESSIONE.test(y) && p && typeof p === 'object') passate.set(y, { da: ID_SESSIONE.test(String(p.da)) ? p.da : null, titolo: unaRiga(p.titolo), quando: Number(p.quando) || 0 });
    }
  } catch {}
  const salva = () => {
    if (!fileTelefono) return;
    try {
      mkdirSync(path.dirname(fileTelefono), { recursive: true, mode: 0o700 });
      writeFileSync(fileTelefono, JSON.stringify({ nuove: [...nuove].slice(-300), copie: Object.fromEntries([...copie].slice(-300)), passate: Object.fromEntries([...passate].slice(-300)), scelte: Object.fromEntries([...scelte].slice(-300)) }), { mode: 0o600 });
    } catch (e) { log('non riesco a salvare le sessioni del telefono: ' + e.message); }
  };

  function sceltaDi(pubblico, app = sessioniApp()) {
    const s = scelte.get(pubblico), mac = (app ?? []).find((f) => f.id === pubblico);
    return { modo: s?.modo ?? BASE.modo, modello: s?.modello ?? (MODELLI.includes(mac?.modello) ? mac.modello : BASE.modello), impegno: s?.impegno ?? (IMPEGNI.includes(mac?.impegno) ? mac.impegno : BASE.impegno) };
  }
  // I lavori in sottofondo (un agente lanciato da Claude che continua dopo la fine della risposta): finché ce n'è uno
  // la sessione sta lavorando, anche se la risposta è finita. Prima il cerchietto si fermava (utente, 2 dicembre 2026).
  function compitiVivi(viva) {
    for (const [id, t] of viva.compiti) if (adesso() - t > LIMITI.compitoMutoMs) viva.compiti.delete(id);
    return viva.compiti.size;
  }
  const occupata = (viva) => viva.lavora || compitiVivi(viva) > 0;
  const conPermesso = (pubblico) => [...permessi.values()].some((p) => p.sessione === pubblico);
  // Finito l'ultimo lavoro in sottofondo: di solito Claude riparte da solo per dire com'è andata. Se non riparte, si chiude.
  function forseFinita(viva) {
    setTimeout(() => {
      if (vive.get(viva.pubblico) !== viva || occupata(viva)) return;
      evento('fine', { sessione: viva.pubblico });
      if (viva.diretta && !conPermesso(viva.pubblico)) spegni(viva);
    }, LIMITI.dopoCompitoMs).unref?.();
  }

  function evento(tipo, dati) {
    const voce = { tipo, ...dati, ora: new Date(adesso()).toISOString() };
    const pezzo = { id: ++ultimoEvento, voce };
    eventi.push(pezzo);
    if (eventi.length > LIMITI.eventiTenuti) eventi.shift();
    inviaEvento(pezzo);
  }
  function testo(tipo, sessione, t) {
    for (let i = 0; i < t.length; i += LIMITI.testoOut) evento(tipo, { sessione, testo: t.slice(i, i + LIMITI.testoOut) });
  }

  // Una sessione è «nostra» (ci si può scrivere direttamente) solo se è nata dal telefono o è una sua copia, e non è
  // dell'app Claude: né passata con «Continua sul Mac», né presente tra le sessioni dell'app.
  function nellApp(id, app = sessioniApp()) { return passate.has(id) || (app ?? []).some((f) => f.id === id); }

  // Dove continuare una sessione: la sua copia, se c'è ed è la più recente; altrimenti la sessione stessa.
  async function bersaglio(pubblico) {
    const app = sessioniApp();
    // Di una sessione lunga Claude Code a volte non sa dire la cartella (succede con le copie): vale quella
    // dell'originale, o quella che conosce l'app Claude. Senza, il telefono riceveva «cartella non ammessa».
    const cartellaApp = (app ?? []).find((f) => f.id === pubblico)?.cwd;
    let x = await sdk.getSessionInfo(pubblico);
    if (x && !x.cwd && cartellaApp) x = { ...x, cwd: cartellaApp };
    const copia = copie.get(pubblico);
    if (copia && !nellApp(copia, app)) {
      const y = await sdk.getSessionInfo(copia);
      if (y && (!x || y.lastModified >= x.lastModified)) return { reale: copia, info: { ...y, cwd: y.cwd ?? x?.cwd ?? cartellaApp }, nostra: true };
    }
    return x ? { reale: pubblico, info: x, nostra: nuove.has(pubblico) && !nellApp(pubblico, app) } : null;
  }

  // attiva (il computer verde nell'app): la sessione è accesa, qui dal telefono oppure nell'app Claude del Mac. Per
  // quelle che l'app Claude non conosce vale «usata da poco».
  function voceElenco(id, titolo, cartella, ultimo, { fissata = false, remota = false, laterale = false, modello: modelloMac = '', impegno: impegnoMac = '' } = {}, accesaSulMac) {
    const viva = vive.get(id), scelta = scelte.get(id);
    const quando = Math.round(Math.max(ultimo, viva?.usata ?? 0));
    return {
      id, titolo: taglia(unaRiga(titolo) || 'Senza titolo', LIMITI.titolo), cartella, ultimo: quando, fissata, remota, laterale,
      attiva: !!viva || (accesaSulMac ?? adesso() - quando < LIMITI.recenteMs), telefono: nuove.has(id) || passate.has(id), lavora: !!viva && occupata(viva),
      attesa: conPermesso(id),
      modo: scelta?.modo ?? BASE.modo, modello: scelta?.modello ?? (MODELLI.includes(modelloMac) ? modelloMac : BASE.modello), impegno: scelta?.impegno ?? (IMPEGNI.includes(impegnoMac) ? impegnoMac : BASE.impegno),
      // daPassare: sul Mac questa parte non c'è ancora (sessione nata dal telefono, o copia): serve «Continua sul Mac».
      daPassare: nuove.has(id) && !passate.has(id) && !(sessioniAppOra ?? []).some((f) => f.id === id),
      // Solo per le sessioni che non stanno girando qui: quelle le segue già «lavora». Con il passo in corso, se c'è.
      ...(() => { const m = viva ? false : sulMac(id), lavora = m === true || m?.lavora === true; return { alMac: lavora, ...(lavora && m?.passo ? { passo: m.passo } : {}) }; })(),
    };
  }

  // L'elenco: le sessioni dell'app Claude (con fissata, Controllo remoto, laterale: l'app filtra) e quelle nate dal
  // telefono. Le copie fatte dal telefono non ci sono mai.
  let sessioniAppOra = null;
  async function elenco() {
    let sessioni = [];
    const fisse = sessioniApp();
    sessioniAppOra = fisse;
    if (fisse === null) {
      for (const s of await sdk.listSessions({ limit: 200 })) {
        if (!ID_SESSIONE.test(s.sessionId) || !s.cwd || !cartellaAmmessa(s.cwd, home) || [...copie.values()].includes(s.sessionId)) continue;
        sessioni.push(voceElenco(s.sessionId, s.customTitle || s.summary || s.firstPrompt, s.cwd, s.lastModified));
      }
    } else {
      // Una sessione di cui il telefono ha passato la copia all'app Claude è superata da quella copia: resta fuori
      // dall'elenco, finché sul Mac non la si usa di nuovo.
      const superata = (f) => [...passate.values()].some((p) => p.da === f.id && f.ultimo <= p.quando);
      const ripetizioni = ripetizioniNascoste(fisse, new Set([...vive.keys(), ...nuove, ...passate.keys(), ...copie.keys()]));
      for (const f of fisse) {
        if (!cartellaAmmessa(f.cwd, home) || superata(f) || ripetizioni.has(f.id)) continue;
        const copia = copie.get(f.id), y = copia ? await sdk.getSessionInfo(copia) : undefined;
        let titolo = f.titolo || passate.get(f.id)?.titolo;
        if (!titolo) { const info = await sdk.getSessionInfo(f.id); titolo = info?.customTitle || info?.summary || info?.firstPrompt; }
        const v = voceElenco(f.id, titolo, f.cwd, Math.max(f.ultimo, y?.lastModified ?? 0), f, accesa(f, fisse) === true);
        // Il telefono sta continuando una copia più recente dell'originale: sul Mac non si vede finché non la si passa.
        if (copia && y && !nellApp(copia, fisse) && y.lastModified >= ((await sdk.getSessionInfo(f.id))?.lastModified ?? 0)) v.daPassare = true;
        sessioni.push(v);
      }
      // Non tornano in elenco: una sessione archiviata sul Mac, e una copia già superata da una copia più recente
      // passata al Mac (restava una seconda riga grigia con lo stesso nome: utente, 2 dicembre 2026).
      const fuori = (id) => fisse.archiviate?.has(id) || [...passate.values()].some((p) => p.da === id);
      for (const id of new Set([...nuove, ...passate.keys()])) {
        if (sessioni.some((s) => s.id === id) || fuori(id)) continue;
        const info = await sdk.getSessionInfo(id);
        if (info?.cwd && cartellaAmmessa(info.cwd, home)) sessioni.push(voceElenco(id, passate.get(id)?.titolo || info.customTitle || info.summary || info.firstPrompt, info.cwd, info.lastModified));
      }
    }
    // Se sono troppe, si lasciano fuori prima le chat laterali, poi le più vecchie; le fissate restano sempre.
    sessioni.sort((a, b) => Number(b.fissata) - Number(a.fissata) || Number(a.laterale) - Number(b.laterale) || b.ultimo - a.ultimo);
    sessioni = sessioni.slice(0, LIMITI.sessioni).sort((a, b) => b.ultimo - a.ultimo);
    while (sessioni.length && JSON.stringify(sessioni).length > LIMITI.byteRisposta) sessioni.pop();
    return { tipo: 'elenco', sessioni };
  }

  // Una copia rimasta accesa qui, ma ferma, mentre l'originale sul Mac è andato avanti: è superata. La si spegne, così
  // telefono e orologio tornano a vedere (e a scrivere) la sessione vera del Mac.
  async function lasciaCopiaSuperata(pubblico) {
    const viva = vive.get(pubblico);
    if (!viva || viva.id === pubblico || occupata(viva) || conPermesso(pubblico)) return;
    const x = await sdk.getSessionInfo(pubblico), y = await sdk.getSessionInfo(viva.id);
    if (x && y && x.lastModified > y.lastModified) { log(`sessione ${pubblico.slice(0, 8)}: sul Mac è andata avanti, lascio la copia ${viva.id.slice(0, 8)}`); spegni(viva); }
  }

  async function cronologia(sessione, prima) {
    await lasciaCopiaSuperata(sessione);
    const reale = vive.get(sessione)?.id ?? (await bersaglio(sessione))?.reale ?? sessione;
    const messaggi = await sdk.getSessionMessages(reale);
    return { tipo: 'cronologia', sessione, ...pagina(vociDa(messaggi), prima) };
  }

  function nuovoIdPermesso() {
    let id;
    do { id = Array.from({ length: 5 }, () => LETTERE[randomInt(LETTERE.length)]).join(''); } while (permessi.has(id));
    return id;
  }
  function chiediPermesso(viva, nome, input, opzioni = {}) {
    return new Promise((ok) => {
      const id = nuovoIdPermesso();
      const chiudi = (si, motivo) => {
        if (!permessi.delete(id)) return;
        evento('permesso-chiuso', { sessione: viva.pubblico, permesso: id, scelta: si ? 'si' : 'no' });
        ok(si ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: motivo });
      };
      permessi.set(id, { sessione: viva.pubblico, chiudi });
      opzioni.signal?.addEventListener?.('abort', () => chiudi(false, 'Richiesta annullata.'), { once: true });
      let anteprima = ''; try { anteprima = JSON.stringify(input, null, 1); } catch {}
      evento('permesso', {
        sessione: viva.pubblico, permesso: id, strumento: taglia(String(opzioni.displayName || nome), 200),
        descrizione: taglia(unaRiga(opzioni.title || opzioni.description || opzioni.decisionReason || riassunto(nome, input)), LIMITI.campo),
        anteprima: taglia(anteprima, LIMITI.campo),
      });
    });
  }

  function spegni(viva) {
    if (vive.get(viva.pubblico) === viva) vive.delete(viva.pubblico);
    for (const p of [...permessi.values()]) if (p.sessione === viva.pubblico) p.chiudi(false, 'Sessione chiusa.');
    viva.coda.fine();
    try { viva.abort.abort(); } catch {}
  }

  async function leggi(viva) {
    try {
      for await (const m of viva.q) {
        viva.usata = adesso();
        const tm = viva.tempi;
        if (tm && tm.primo === null) tm.primo = adesso();
        if (m?.type === 'system') {
          const agente = m.task_type === 'local_agent' || m.task_type === 'local_workflow' || !!m.subagent_type || !!m.workflow_name;
          if (m.subtype === 'task_started' && typeof m.task_id === 'string' && agente && !m.ambient) viva.compiti.set(m.task_id, adesso());
          else if (m.subtype === 'task_progress' && viva.compiti.has(m.task_id)) {
            viva.compiti.set(m.task_id, adesso());
            // Fuori da una risposta nessun altro racconta che cosa succede: un avanzamento ogni tanto.
            if (!viva.lavora && adesso() - viva.passoSotto >= LIMITI.passoSottoMs) {
              viva.passoSotto = adesso();
              const cosa = unaRiga(m.summary || m.description), con = unaRiga(m.last_tool_name);
              if (cosa) evento('aggiornamento', { sessione: viva.pubblico, testo: taglia('In sottofondo: ' + cosa + (con ? ' · ' + con : ''), 200) });
            }
          } else if ((m.subtype === 'task_notification' || (m.subtype === 'task_updated' && ['completed', 'failed', 'killed'].includes(m.patch?.status))) && viva.compiti.delete(m.task_id)) {
            if (!occupata(viva)) forseFinita(viva);
          } else if (m.subtype === 'status' && MODI.includes(m.permissionMode) && (scelte.get(viva.pubblico)?.modo ?? BASE.modo) !== m.permissionMode) {
            // Claude Code ha cambiato modalità da solo (per esempio uscendo da «pianifica»): il telefono mostra quella vera.
            scelte.set(viva.pubblico, { ...scelte.get(viva.pubblico), modo: m.permissionMode }); salva();
          }
        } else if (m?.type === 'assistant' && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
          viva.lavora = true;   // anche quando riparte da solo, alla fine di un lavoro in sottofondo
          for (const b of m.message.content) {
            if (b?.type === 'text' && b.text?.trim()) { if (tm && tm.risposta === null) tm.risposta = adesso(); testo('risposta', viva.pubblico, b.text.trim()); }
            else if (b?.type === 'tool_use') evento('aggiornamento', { sessione: viva.pubblico, testo: riassunto(b.name, b.input) });
          }
        } else if (m?.type === 'result') {
          viva.lavora = false;
          if (tm) {
            const s = (t) => (t === null ? '—' : ((t - tm.arrivo) / 1000).toFixed(1) + ' s');
            log(`tempi ${viva.id.slice(0, 8)}${tm.voce ? ' (voce)' : ''}: preparazione ${((tm.pronta - tm.arrivo) / 1000).toFixed(1)} s, primo segno ${s(tm.primo)}, prima risposta ${s(tm.risposta)}, fine ${s(adesso())}`);
            viva.tempi = null;
          }
          // Scritta direttamente in una sessione dell'app Claude: finita la risposta la si rilascia, così l'app Claude
          // (o il prossimo messaggio dal telefono) la riprende rileggendo tutto, e non restano due programmi accesi.
          // Con un lavoro in sottofondo ancora in corso non si rilascia e non si dice «finito»: Claude sta ancora lavorando.
          const sotto = compitiVivi(viva) > 0;
          if (viva.diretta) setTimeout(() => { if (!occupata(viva) && !conPermesso(viva.pubblico)) spegni(viva); }, LIMITI.direttaMs).unref?.();
          const errore = m.is_error || (m.subtype && m.subtype !== 'success');
          if (errore || !sotto) evento('fine', { sessione: viva.pubblico, ...(errore ? { testo: testoErrore(m) } : {}) });
          if (!viva.diretta && !sotto) passaDaSolo(viva);
          else log(`sessione ${viva.id.slice(0, 8)}: risposta finita, ma un lavoro in sottofondo continua`);
        }
      }
    } catch (e) {
      if (!viva.abort.signal.aborted) { log(`sessione ${viva.id.slice(0, 8)}: ${e.message}`); evento('fine', { sessione: viva.pubblico, testo: 'Claude Code si è fermato: ' + taglia(String(e.message ?? e), 300) }); }
    } finally {
      spegni(viva);
      viva.lavora = false;
    }
  }

  function accendi({ id, pubblico, cwd, resume, copia, diretta = false }) {
    if (vive.size >= LIMITI.sessioniVive) {
      const ferma = [...vive.values()].filter((v) => !occupata(v) && !conPermesso(v.pubblico)).sort((a, b) => a.usata - b.usata)[0];
      if (!ferma) return null;
      spegni(ferma);
    }
    const coda = new Coda(), abort = new AbortController();
    const viva = { id, pubblico, cwd, coda, abort, q: null, lavora: false, usata: adesso(), diretta, tempi: null, compiti: new Map(), passoSotto: 0, conSalto: false };
    const scelta = sceltaDi(pubblico);
    viva.conSalto = scelta.modo === 'bypassPermissions';
    const options = {
      cwd, abortController: abort, permissionMode: scelta.modo, ...(viva.conSalto ? { allowDangerouslySkipPermissions: true } : {}), ...(scelta.modello ? { model: scelta.modello } : {}), ...(scelta.impegno ? { effort: scelta.impegno } : {}), settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: ISTRUZIONI }, disallowedTools: ['AskUserQuestion'],
      canUseTool: (nome, input, opzioni) => chiediPermesso(viva, nome, input, opzioni),
      ...(resume ? { resume } : {}), ...(copia ? { forkSession: true, sessionId: id } : resume ? {} : { sessionId: id }),
    };
    viva.q = sdk.query({ prompt: coda, options });
    vive.set(pubblico, viva);
    leggi(viva);
    return viva;
  }

  function troppi() {
    const t = adesso();
    while (arrivi.length && t - arrivi[0] > 60000) arrivi.shift();
    if (arrivi.length >= LIMITI.messaggiAlMinuto) return true;
    arrivi.push(t); return false;
  }

  // In attesa che il Mac si liberi: il telefono lo sa subito (il messaggio è arrivato al Mac), e la chat lo dice.
  function mettiInAttesa(m, testo) {
    const a = inAttesa.get(m.sessione) ?? { messaggi: [], da: adesso() };
    if (a.messaggi.length >= 5) return { tipo: 'rifiutato', id: m.id, motivo: 'troppi_in_attesa' };
    a.messaggi.push({ testo, voce: String(m.id).startsWith('v') });
    inAttesa.set(m.sessione, a);
    if (a.messaggi.length === 1) {
      evento('aggiornamento', { sessione: m.sessione, testo: 'Sul Mac questa sessione è occupata: il tuo messaggio parte appena si libera.' });
      log(`sessione ${m.sessione.slice(0, 8)}: occupata sul Mac, il messaggio aspetta`);
    }
    controlloAttese ??= setInterval(controllaAttese, LIMITI.attesaMacOgniMs);
    return { tipo: 'ricevuto', id: m.id, sessione: m.sessione };
  }
  async function controllaAttese() {
    if (controllando) return;
    controllando = true;
    try {
      for (const [pubblico, a] of [...inAttesa]) {
        if (adesso() - a.da > LIMITI.attesaMacMs) {
          inAttesa.delete(pubblico);
          evento('fine', { sessione: pubblico, testo: 'Il messaggio non è partito: sul Mac la sessione è rimasta occupata troppo a lungo. Riprova più tardi.' });
          continue;
        }
        const t = await bersaglio(pubblico), app = sessioniApp() ?? [];
        const voce = t && app.find((f) => f.id === t.reale);
        if (!t || !voce) { inAttesa.delete(pubblico); evento('fine', { sessione: pubblico, testo: 'Il messaggio non è partito: la sessione non c’è più sul Mac.' }); continue; }
        let libera = !accesa(voce, app, true);
        if (!libera && vive.size < LIMITI.sessioniVive) { const esito = await pausa(voce, app); if (esito === true || esito?.ok === true) libera = !accesa(voce, app, true); }
        if (!libera || !inAttesa.has(pubblico)) continue;
        const viva = accendi({ id: t.reale, pubblico, cwd: t.info.cwd, resume: t.reale, diretta: true });
        if (!viva) continue;
        inAttesa.delete(pubblico);
        log(`sessione ${t.reale.slice(0, 8)}: si è liberata sul Mac, consegno ${a.messaggi.length === 1 ? 'il messaggio' : 'i ' + a.messaggi.length + ' messaggi'} in attesa`);
        viva.lavora = true; viva.usata = adesso();
        viva.tempi = { arrivo: a.da, pronta: adesso(), primo: null, risposta: null, voce: a.messaggi.some((x) => x.voce) };
        for (const x of a.messaggi) viva.coda.metti({ type: 'user', message: { role: 'user', content: x.testo }, parent_tool_use_id: null });
      }
    } catch (e) { log('errore nel controllo dei messaggi in attesa: ' + e.message); }
    finally {
      controllando = false;
      if (!inAttesa.size && controlloAttese) { clearInterval(controlloAttese); controlloAttese = null; }
    }
  }

  async function messaggio(m) {
    const arrivo = adesso();
    const testo = typeof m.testo === 'string' ? m.testo.trim() : '';
    if (!testo || testo.length > LIMITI.testoIn) return { tipo: 'rifiutato', id: m.id, motivo: 'testo_non_valido' };
    if (troppi()) return { tipo: 'rifiutato', id: m.id, motivo: 'troppi_messaggi' };
    // Se per questa sessione c'è già un messaggio in attesa, anche questo si accoda dietro.
    if (typeof m.sessione === 'string' && inAttesa.has(m.sessione)) return mettiInAttesa(m, testo);
    let viva, avvisoCopia = false;
    if (typeof m.sessione === 'string') {
      if (!ID_SESSIONE.test(m.sessione)) return { tipo: 'rifiutato', id: m.id, motivo: 'sessione_sconosciuta' };
      await lasciaCopiaSuperata(m.sessione);
      viva = vive.get(m.sessione);
      if (!viva) {
        const t = await bersaglio(m.sessione);
        if (!t) return { tipo: 'rifiutato', id: m.id, motivo: 'sessione_sconosciuta' };
        if (!cartellaAmmessa(t.info.cwd, home)) return { tipo: 'rifiutato', id: m.id, motivo: 'cartella_non_ammessa' };
        if (t.nostra) viva = accendi({ id: t.reale, pubblico: m.sessione, cwd: t.info.cwd, resume: t.reale });
        else {
          // Nata altrove. Se è dell'app Claude e in questo momento l'app non la tiene accesa, ci si scrive
          // direttamente (niente copia: sul Mac si ritrova tutto nella stessa sessione). Se è accesa, o non si può
          // sapere (terminale), si continua una copia, mai lo stesso file.
          const app = sessioniApp() ?? [];
          const voce = app.find((f) => f.id === t.reale) ?? (passate.has(t.reale) ? { id: t.reale, altriId: [], creata: 0, ultimo: t.info.lastModified ?? 0 } : null);
          let libera = !!voce && !accesa(voce, app, true), inPausa = false, motivo = '';
          // Accesa ma ferma: la si mette in pausa come farebbe l'app Claude, poi si ricontrolla.
          if (voce && !libera && vive.size < LIMITI.sessioniVive) {
            const esito = await pausa(voce, app);
            if (esito === true || esito?.ok === true) { inPausa = true; libera = !accesa(voce, app, true); } else motivo = esito?.motivo ?? '';
          }
          // Occupata sul Mac: il messaggio aspetta qui che si liberi, poi va nella sessione vera (niente copia).
          // Anche quando la pausa è partita ma il processo non si è ancora spento (una sessione lunga ci mette più
          // dell'attesa): tra pochi secondi sarà libera. Prima qui nasceva una copia (2 dicembre 2026, due volte).
          // «spenta» qui vuol dire: nessun processo suo, ma un processo dell'app Claude non riconosciuto e la sessione usata
          // da poco. Il dubbio dura LIMITI.ignotaMs: si aspetta, poi si scrive nella sessione vera (prima nasceva una copia).
          if (!libera && ['occupata', 'recente', 'non_si_e_spenta', 'spenta'].includes(motivo)) return mettiInAttesa(m, testo);
          if (libera) {
            viva = accendi({ id: t.reale, pubblico: m.sessione, cwd: t.info.cwd, resume: t.reale, diretta: true });
            if (viva) log(`sessione ${t.reale.slice(0, 8)}: ${inPausa ? 'messa in pausa' : 'spenta'} nell’app Claude, scrivo direttamente`);
          } else {
            const copia = randomUUID();
            viva = accendi({ id: copia, pubblico: m.sessione, cwd: t.info.cwd, resume: m.sessione, copia: true });
            if (viva) {
              copie.set(m.sessione, copia); salva();
              log(`sessione ${t.reale.slice(0, 8)}: accesa sul Mac, continuo una copia (motivo: ${motivo || (voce ? 'troppe sessioni accese qui' : 'non è dell’app Claude')})`);
              avvisoCopia = true;
            }
          }
        }
      }
    } else {
      if (!cartellaAmmessa(m.cartella, home)) return { tipo: 'rifiutato', id: m.id, motivo: 'cartella_non_ammessa' };
      const id = randomUUID();
      // Una sessione nuova può nascere già con la modalità e il modello scelti nell'app.
      const iniziale = { ...(MODI.includes(m.modo) ? { modo: m.modo } : {}), ...(MODELLI.includes(m.modello) ? { modello: m.modello } : {}), ...(IMPEGNI.includes(m.impegno) ? { impegno: m.impegno } : {}) };
      if (iniziale.modo || iniziale.modello || iniziale.impegno) scelte.set(id, iniziale);
      viva = accendi({ id, pubblico: id, cwd: realpathSync(m.cartella) });
      if (!viva) scelte.delete(id);
      if (viva) { nuove.add(id); salva(); }
    }
    if (!viva) return { tipo: 'rifiutato', id: m.id, motivo: 'troppe_sessioni' };
    viva.lavora = true; viva.usata = adesso();
    // I messaggi della voce arrivano dal Worker con un id che comincia per «v».
    viva.tempi = { arrivo, pronta: adesso(), primo: null, risposta: null, voce: String(m.id).startsWith('v') };
    viva.coda.metti({ type: 'user', message: { role: 'user', content: testo }, parent_tool_use_id: null });
    // Lo dice anche la chat: così si sa che sul Mac questa parte arriva solo con «Continua sul Mac».
    if (avvisoCopia) evento('aggiornamento', { sessione: viva.pubblico, testo: 'Sul Mac questa sessione non si può liberare adesso: continuo in una copia. Per ritrovarla sul Mac usa il tasto che compare in alto a destra.' });
    return { tipo: 'ricevuto', id: m.id, sessione: viva.pubblico };
  }

  // «Continua sul Mac»: quello che il telefono ha scritto (in una copia o in una sessione sua) si apre nell'app Claude
  // del Mac, che da lì la continua con tutta la cronologia. Prima si spegne la sessione qui: una sola parte alla volta
  // tiene accesa una sessione. Da quel momento è dell'app Claude: il prossimo messaggio dal telefono ne fa una copia.
  // Il passaggio automatico (utente, 23 dicembre 2026: «Sì, fallo in automatico»): finita una risposta in una chat
  // nata dal telefono o in una copia, se il telefono tace per un po' la chat si apre da sola nell'app Claude del Mac,
  // in sottofondo. Se nel frattempo arriva un altro messaggio si aspetta la risposta dopo. Se non riesce resta il tasto.
  function passaDaSolo(viva) {
    const giro = viva.giroPassa = (viva.giroPassa ?? 0) + 1;
    setTimeout(async () => {
      const ora = vive.get(viva.pubblico);
      if (viva.giroPassa !== giro || (ora && ora !== viva) || occupata(viva) || conPermesso(viva.pubblico) || inAttesa.has(viva.pubblico)) return;
      try {
        const esito = await passa(viva.pubblico, { sfondo: true });
        if (esito.ok) { log(`sessione ${viva.pubblico.slice(0, 8)}: passata da sola all’app Claude del Mac`); manda(esito); }
        else if (!['gia_sul_mac', 'non_del_telefono', 'al_lavoro'].includes(esito.motivo)) log(`sessione ${viva.pubblico.slice(0, 8)}: passaggio automatico non riuscito (${esito.motivo})`);
      } catch (e) { log('errore nel passaggio automatico: ' + e.message); }
    }, LIMITI.passaggioMs).unref?.();
  }

  async function passa(pubblico, { sfondo = false } = {}) {
    const no = (motivo) => ({ tipo: 'passata', sessione: pubblico, ok: false, motivo });
    const app = sessioniApp();
    if (app === null) return no('app_claude_assente');
    const viva = vive.get(pubblico);
    if (viva && (occupata(viva) || conPermesso(pubblico))) return no('al_lavoro');
    // Una sessione scritta direttamente è già quella dell'app Claude: non c'è niente da passare.
    const t = viva && !viva.diretta ? { reale: viva.id, nostra: true, info: await sdk.getSessionInfo(viva.id) } : await bersaglio(pubblico);
    if (!t) return no('sessione_sconosciuta');
    if (!t.nostra) return no(nellApp(t.reale, app) ? 'gia_sul_mac' : 'non_del_telefono');
    if (troppi()) return no('troppi_messaggi');
    if (viva && !viva.diretta) { spegni(viva); await new Promise((ok) => setTimeout(ok, 300)); }
    // Il nome: quello della sessione di partenza, così nell'app Claude non compare «Senza titolo».
    const origine = t.reale !== pubblico ? app.find((f) => f.id === pubblico) : undefined;
    const titolo = unaRiga(origine?.titolo || t.info?.customTitle || t.info?.summary || t.info?.firstPrompt).slice(0, LIMITI.titolo);
    if (origine?.titolo) { try { await sdk.renameSession?.(t.reale, titolo); } catch (e) { log('non riesco a dare il nome alla sessione: ' + e.message); } }
    if (!(await apriNellApp(t.reale, { sfondo }))) return no('app_non_aperta');
    passate.set(t.reale, { da: t.reale !== pubblico ? pubblico : null, titolo, quando: adesso() });
    if (t.reale !== pubblico && scelte.has(pubblico)) scelte.set(t.reale, scelte.get(pubblico));
    if (t.reale !== pubblico) copie.delete(pubblico);
    salva();
    log(`sessione ${t.reale.slice(0, 8)} passata all’app Claude del Mac`);
    return { tipo: 'passata', sessione: pubblico, ok: true, a: t.reale };
  }

  // La modalità dei permessi e il modello di una sessione, scelti dal telefono. Se la sessione è accesa qui il cambio
  // vale subito (e se Claude Code lo rifiuta resta tutto com'era, e lo si dice); altrimenti dal prossimo messaggio.
  async function imposta(m) {
    const pubblico = m.sessione, prima = scelte.get(pubblico), ora = sceltaDi(pubblico);
    const no = (motivo) => ({ tipo: 'impostata', sessione: pubblico, ...ora, ok: false, motivo });
    const modo = m.modo === undefined ? undefined : MODI.includes(m.modo) ? m.modo : null;
    const modello = m.modello === undefined ? undefined : m.modello === '' || MODELLI.includes(m.modello) ? m.modello : null;
    const impegno = m.impegno === undefined ? undefined : m.impegno === '' || IMPEGNI.includes(m.impegno) ? m.impegno : null;
    if (modo === null || modello === null || impegno === null || (modo === undefined && modello === undefined && impegno === undefined)) return no('scelta_non_valida');
    if (!vive.has(pubblico) && !(await bersaglio(pubblico))) return no('sessione_sconosciuta');
    let viva = vive.get(pubblico);
    // «Ignora i permessi» vale solo in una sessione avviata apposta: se questa è accesa in un altro modo la si spegne
    // (riparte al prossimo messaggio, già così). Mai a metà lavoro.
    if (viva && modo === 'bypassPermissions' && !viva.conSalto) {
      if (occupata(viva) || conPermesso(pubblico)) return no('al_lavoro');
      spegni(viva); viva = undefined;
    }
    try {
      if (viva && modo !== undefined && modo !== ora.modo) await viva.q.setPermissionMode(modo);
      if (viva && modello !== undefined && modello !== ora.modello) await viva.q.setModel(modello || undefined);
      if (viva && impegno !== undefined && impegno !== ora.impegno) await viva.q.applyFlagSettings({ effortLevel: impegno || null });
    } catch (e) {
      log(`sessione ${pubblico.slice(0, 8)}: cambio di modalità o modello rifiutato: ${e.message}`);
      return no('rifiutato_da_claude');
    }
    const nuova = { ...prima, ...(modo !== undefined ? { modo } : {}), ...(modello !== undefined ? { modello } : {}), ...(impegno !== undefined ? { impegno } : {}) };
    if (nuova.modello === '') delete nuova.modello;
    if (nuova.impegno === '') delete nuova.impegno;
    scelte.set(pubblico, nuova); salva();
    log(`sessione ${pubblico.slice(0, 8)}: ${[modo !== undefined ? 'modalità ' + modo : '', modello !== undefined ? 'modello ' + (modello || 'predefinito') : '', impegno !== undefined ? 'impegno ' + (impegno || 'predefinito') : ''].filter(Boolean).join(', ')}`);
    return { tipo: 'impostata', sessione: pubblico, ...sceltaDi(pubblico), ok: true };
  }

  // Un messaggio dal Worker. Le risposte vanno con manda().
  async function gestisci(m) {
    if (!m || typeof m !== 'object') return;
    try {
      if (m.tipo === 'elenco') { manda(await elenco()); return; }
      if (m.tipo === 'cronologia' && ID_SESSIONE.test(String(m.sessione))) {
        const prima = Number.isSafeInteger(m.prima) && m.prima >= 0 ? m.prima : undefined;
        manda(await cronologia(m.sessione, prima)); return;
      }
      if (m.tipo === 'messaggio' && ID_MESSAGGIO.test(String(m.id))) { manda(await messaggio(m)); return; }
      if (m.tipo === 'permesso') {
        const id = String(m.id ?? '').toLowerCase();
        if (!ID_PERMESSO.test(id) || (m.scelta !== 'si' && m.scelta !== 'no')) return;
        const p = permessi.get(id);
        if (!p) { manda({ tipo: 'esito-permesso', id, ok: false, motivo: 'nessuna richiesta aperta con questo id' }); return; }
        p.chiudi(m.scelta === 'si', 'L’utente ha detto no dal telefono.');
        manda({ tipo: 'esito-permesso', id, ok: true });
        return;
      }
      if (m.tipo === 'interrompi') {
        // Fermare vale anche per un messaggio che sta ancora aspettando il Mac: non parte più.
        if (inAttesa.delete(String(m.sessione))) evento('fine', { sessione: String(m.sessione), testo: 'Messaggio in attesa annullato.' });
        await vive.get(String(m.sessione))?.q?.interrupt?.(); return;
      }
      if (m.tipo === 'passa' && ID_SESSIONE.test(String(m.sessione))) { manda(await passa(m.sessione)); return; }
      if (m.tipo === 'imposta' && ID_SESSIONE.test(String(m.sessione))) { manda(await imposta(m)); return; }
    } catch (e) {
      log('errore: ' + e.message);
      if (m.tipo === 'passa' && ID_SESSIONE.test(String(m.sessione))) manda({ tipo: 'passata', sessione: m.sessione, ok: false, motivo: 'errore_sul_mac' });
      if (m.tipo === 'imposta' && ID_SESSIONE.test(String(m.sessione))) manda({ tipo: 'impostata', sessione: m.sessione, modo: 'default', modello: '', impegno: '', ok: false, motivo: 'errore_sul_mac' });
      if (m.tipo === 'messaggio' && ID_MESSAGGIO.test(String(m.id))) manda({ tipo: 'rifiutato', id: m.id, motivo: taglia('errore sul Mac: ' + e.message, 200) });
    }
  }

  // Le sessioni ferme da mezz'ora si spengono: restano salvate e si riaccendono al prossimo messaggio.
  function pulizia() {
    for (const v of [...vive.values()]) {
      if (!occupata(v) && adesso() - v.usata > LIMITI.inattivaMs && !conPermesso(v.pubblico)) spegni(v);
    }
  }

  return {
    gestisci, pulizia, eventi, vive, permessi, nuove, copie, passate, inAttesa, scelte,
    suEvento(f) { inviaEvento = f; },
    ferma() { if (controlloAttese) { clearInterval(controlloAttese); controlloAttese = null; } inAttesa.clear(); for (const v of [...vive.values()]) spegni(v); },
  };
}

// --- collegamento al Worker -----------------------------------------------------------------------------------------
export function creaPonte({ url, tokenMac, agente, nome, log = () => {} }) {
  const ponte = {
    collegato: false, salvatoFino: 0, socket: null, attesa: 1000, chiuso: false, riprova: null,
    manda(valore) { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(valore)); },
    evento(pezzo) { if (this.collegato) this.manda({ tipo: 'evento', id: pezzo.id, voce: pezzo.voce }); },
    avvia() {
      if (this.chiuso) return;
      const ws = new WebSocket(url, { headers: { Authorization: 'Bearer ' + tokenMac }, handshakeTimeout: 10000 });
      this.socket = ws;
      let ping;
      ws.on('open', () => {
        this.collegato = true; this.attesa = 1000;
        log('collegato al ponte');
        this.manda({ tipo: 'ciao', cartella: nome });
        for (const pezzo of agente.eventi) if (pezzo.id > this.salvatoFino) this.evento(pezzo);
        ping = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send('ping'); }, LIMITI.pingMs);
      });
      ws.on('message', (dati) => {
        const testo = String(dati); if (testo === 'pong') return;
        let m; try { m = JSON.parse(testo); } catch { return; }
        if (m?.tipo === 'salvato' && Number.isSafeInteger(m.id)) { this.salvatoFino = Math.max(this.salvatoFino, m.id); return; }
        agente.gestisci(m);
      });
      ws.on('unexpected-response', (_req, res) => { log(`il ponte ha rifiutato il collegamento (${res.statusCode})`); });
      ws.on('error', (e) => { log('ponte: ' + (e.code ?? e.message)); });
      ws.on('close', (codice, motivo) => {
        clearInterval(ping);
        const era = this.collegato;
        this.collegato = false; this.socket = null;
        if (era) log(`ponte chiuso (${codice}${motivo?.length ? ' ' + motivo : ''})`);
        if (this.chiuso) return;
        // Un altro Mac ha preso il posto: non si fa a gara (si ruberebbero il posto a vicenda).
        if (String(motivo) === 'sostituito') { this.chiuso = true; log('un altro programma ClaudeVoce ha preso il posto di questo: mi fermo'); return; }
        // L'attesa prima di ricollegarsi deve tenere acceso il programma: senza sessioni accese non c'è altro a farlo,
        // e Node si chiuderebbe (era successo dopo un deploy del Worker).
        this.riprova = setTimeout(() => { this.riprova = null; this.avvia(); }, this.attesa);
        this.attesa = Math.min(this.attesa * 2, LIMITI.attesaMaxMs);
      });
    },
    ferma() { this.chiuso = true; clearTimeout(this.riprova); try { this.socket?.close(1000, 'agente_chiuso'); } catch {} },
  };
  agente.suEvento((pezzo) => ponte.evento(pezzo));
  return ponte;
}

// --- avvio --------------------------------------------------------------------------------------------------------
// L'accesso di lunga durata di Claude Code (creato una volta con «claude setup-token», utente 22 dicembre 2026): se c'è
// private/claude-oauth-token, Claude Code avviato da qui usa quello invece dell'accesso normale del Mac, che scade
// dopo qualche settimana. Il token resta nel file e nell'ambiente del programma: mai nel registro.
export function accessoLungo(radice, env = process.env) {
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return 'ambiente';
  const file = path.join(radice, 'private', 'claude-oauth-token');
  if (!existsSync(file)) return 'normale';
  const t = readFileSync(file, 'utf8').trim();
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(t)) return 'non_valido';
  env.CLAUDE_CODE_OAUTH_TOKEN = t;
  return 'lunga_durata';
}

export function configPonte(radice, env = process.env) {
  const privato = (nome) => path.join(radice, 'private', nome);
  let url = env.AGENTE_PONTE_URL;
  if (!url && existsSync(privato('ponte.json'))) { try { url = JSON.parse(readFileSync(privato('ponte.json'), 'utf8')).url; } catch { throw new Error('private/ponte.json non valido'); } }
  if (!url) throw new Error('manca private/ponte.json con l’indirizzo del Worker');
  const indirizzo = new URL(url);
  const locale = indirizzo.hostname === '127.0.0.1' || indirizzo.hostname === 'localhost';
  if (indirizzo.protocol !== 'wss:' && !(locale && indirizzo.protocol === 'ws:')) throw new Error('il ponte vuole wss:// (ws:// solo su 127.0.0.1)');
  const fileMac = env.AGENTE_MAC_TOKEN_FILE ?? privato('mac-token');
  if (!existsSync(fileMac)) throw new Error('manca private/mac-token');
  const tokenMac = readFileSync(fileMac, 'utf8').trim();
  if (tokenMac.length < 32) throw new Error('private/mac-token troppo corto');
  return { url: indirizzo.toString(), tokenMac, fileTelefono: env.AGENTE_FILE_TELEFONO ?? privato('sessioni-telefono.json') };
}

export async function avvia({ sdk, radice, env = process.env, sessioniApp, apriNellApp, accesa, pausa, log, accesso }) {
  // Il registro va sullo schermo e, con l'ora, in private/agente.log (fuori da git): serve a capire dopo cosa è successo.
  if (!log) {
    const file = path.join(radice, 'private', 'agente.log');
    try { if (statSync(file).size > 1024 * 1024) writeFileSync(file, readFileSync(file, 'utf8').slice(-256 * 1024), { mode: 0o600 }); } catch {}
    log = (r) => {
      process.stderr.write('[ClaudeVoce] ' + r + '\n');
      try { appendFileSync(file, new Date().toISOString() + ' ' + r + '\n', { mode: 0o600 }); } catch {}
    };
  }
  const config = configPonte(radice, env);
  if (accesso) log('accesso di Claude Code: ' + accesso);
  let ponte;
  const agente = creaAgente({ sdk, manda: (v) => ponte.manda(v), log, fileTelefono: config.fileTelefono, ...(sessioniApp ? { sessioniApp } : {}), ...(apriNellApp ? { apriNellApp } : {}), ...(accesa ? { accesa } : {}), ...(pausa ? { pausa } : {}) });
  ponte = creaPonte({ url: config.url, tokenMac: config.tokenMac, agente, nome: taglia(os.hostname().replace(/\.local$/, ''), 120), log });
  const pulizia = setInterval(() => agente.pulizia(), 60000); pulizia.unref?.();
  ponte.avvia();
  return { agente, ponte, ferma() { clearInterval(pulizia); ponte.ferma(); agente.ferma(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const radice = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (process.env.ANTHROPIC_API_KEY) process.stderr.write('[ClaudeVoce] attenzione: ANTHROPIC_API_KEY è impostata, quindi Claude Code userà la chiave API (a consumo) invece dell’abbonamento.\n');
  const accesso = accessoLungo(radice);
  process.stderr.write('[ClaudeVoce] accesso di Claude Code: ' + ({ lunga_durata: 'di lunga durata (private/claude-oauth-token)', ambiente: 'dalla variabile CLAUDE_CODE_OAUTH_TOKEN', normale: 'quello normale del Mac (scade dopo qualche settimana)', non_valido: 'private/claude-oauth-token non valido, uso quello normale del Mac' })[accesso] + '\n');
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  try {
    const { ferma } = await avvia({ sdk, radice, accesso });
    process.stderr.write('[ClaudeVoce] acceso: l’app sull’iPhone vede le sessioni di Claude Code di questo Mac. Ctrl-C per spegnere.\n');
    const fine = () => { ferma(); setTimeout(() => process.exit(0), 300); };
    process.on('SIGINT', fine); process.on('SIGTERM', fine);
  } catch (e) {
    process.stderr.write('[ClaudeVoce] non parto: ' + e.message + '\n');
    process.exit(1);
  }
}
