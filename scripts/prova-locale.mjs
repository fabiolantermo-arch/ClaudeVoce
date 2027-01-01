#!/usr/bin/env node
// Prova di tutta la catena: Worker ↔ programma del Mac (mac/agente.mjs, con l'Agent SDK finto) e un'app finta
// collegata al Worker. Le chiavi non vengono mai stampate.
//   node scripts/prova-locale.mjs           Worker in locale (wrangler dev), chiavi casuali usate solo qui
//   node scripts/prova-locale.mjs --cloud   Worker pubblicato, con private/ponte.json, private/mac-token e
//                                           private/app-token (sostituisce per un momento il programma vero sul Mac,
//                                           e lascia nello storico dell'app i messaggi di prova)
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { creaAgente, creaPonte } from '../mac/agente.mjs';
import { sdkFinto, sessioniAppFinte, apriFinta, accesaFinta, pausaFinta, aperteFinte, SESSIONE_A, SESSIONE_B } from './sdk-finto.mjs';

const radice = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(path.join(tmpdir(), 'claudevoce-prova-'));
const cloud = process.argv.includes('--cloud');
const privato = (nome) => readFileSync(path.join(radice, 'private', nome), 'utf8').trim();
const tokenMac = cloud ? privato('mac-token') : randomBytes(32).toString('hex'), tokenApp = cloud ? privato('app-token') : randomBytes(32).toString('hex');
const figli = [];
let fallite = 0;
const esito = (ok, frase) => { console.log((ok ? 'PASS ' : 'FAIL ') + frase); if (!ok) fallite++; };
const portaLibera = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const attendi = (ms) => new Promise((ok) => setTimeout(ok, ms));
function coda() {
  const valori = [], attese = new Set();
  return {
    metti(v) { if (![...attese].some((f) => f(v))) valori.push(v); },
    prendi(cond, ms = 5000) {
      const i = valori.findIndex(cond); if (i >= 0) return Promise.resolve(valori.splice(i, 1)[0]);
      return new Promise((ok, no) => {
        const t = setTimeout(() => { attese.delete(f); no(new Error('tempo scaduto')); }, ms);
        const f = (v) => { if (!cond(v)) return false; clearTimeout(t); attese.delete(f); ok(v); return true; };
        attese.add(f);
      });
    },
  };
}

try {
  // 1. Worker: in locale, oppure quello pubblicato
  let base, wsBase;
  if (cloud) {
    const ponte = new URL(JSON.parse(privato('ponte.json')).url);
    base = 'https://' + ponte.host; wsBase = 'wss://' + ponte.host;
  } else {
    const porta = await portaLibera();
    const wrangler = spawn('npx', ['wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(porta), '--persist-to', path.join(temp, 'stato'),
      '--var', 'MAC_TOKEN:' + tokenMac, '--var', 'APP_TOKEN:' + tokenApp], { cwd: radice, stdio: ['ignore', 'pipe', 'pipe'] });
    figli.push(wrangler);
    wrangler.stdout.on('data', () => {}); wrangler.stderr.on('data', () => {});
    base = `http://127.0.0.1:${porta}`; wsBase = `ws://127.0.0.1:${porta}`;
  }
  let pronto = false;
  for (let i = 0; i < 120 && !pronto; i++) { try { pronto = (await (await fetch(base + '/')).text()) === 'ClaudeVoce\n'; } catch {} if (!pronto) await attendi(500); }
  esito(pronto, cloud ? 'Worker pubblicato risponde' : 'Worker in locale risponde');
  if (!pronto) throw new Error('Worker non raggiungibile');

  // 2. Il programma del Mac, con l'Agent SDK finto (nessun Claude vero)
  const sdk = sdkFinto();
  const agente = creaAgente({ sdk, manda: (v) => ponte.manda(v), fileTelefono: path.join(temp, 'telefono.json'), sessioniApp: sessioniAppFinte, apriNellApp: apriFinta, accesa: accesaFinta, pausa: pausaFinta });
  const ponte = creaPonte({ url: `${wsBase}/api/mac`, tokenMac, agente, nome: 'Mac di prova' });
  ponte.avvia();
  for (let i = 0; i < 50 && !ponte.collegato; i++) await attendi(100);
  esito(ponte.collegato, 'il programma del Mac si collega al Worker con il token del Mac');

  // 3. App finta
  const dallApp = coda();
  const rifiutata = await new Promise((ok) => { const ws = new WebSocket(`${wsBase}/api/app`, { headers: { Authorization: 'Bearer ' + tokenMac } }); ws.on('unexpected-response', (_q, r) => ok(r.statusCode)); ws.on('open', () => { ws.close(); ok(101); }); ws.on('error', () => {}); });
  esito(rifiutata === 401, 'l’app con il token del Mac è rifiutata (401)');
  const app = new WebSocket(`${wsBase}/api/app`, { headers: { Authorization: 'Bearer ' + tokenApp } });
  app.on('message', (d) => dallApp.metti(JSON.parse(String(d))));
  const manda = (v) => app.send(JSON.stringify(v));
  const benvenuto = await dallApp.prendi((m) => m.tipo === 'collegato');
  esito(benvenuto.mac?.collegato === true && benvenuto.mac.cartella === 'Mac di prova', 'l’app vede il Mac collegato');

  manda({ tipo: 'elenco' });
  const elenco = await dallApp.prendi((m) => m.tipo === 'elenco');
  esito(elenco.sessioni.map((s) => s.id).join() === [SESSIONE_A, SESSIONE_B].join(), 'l’app riceve l’elenco delle sessioni del Mac');
  manda({ tipo: 'cronologia', sessione: SESSIONE_A });
  const cron = await dallApp.prendi((m) => m.tipo === 'cronologia');
  esito(cron.voci.length === 4 && cron.voci[2].ruolo === 'strumento', 'l’app riceve la cronologia della sessione');

  manda({ tipo: 'guardo', sessione: SESSIONE_A });
  manda({ tipo: 'messaggio', id: 'p1', testo: '[prova automatica] Ciao Claude', sessione: SESSIONE_A });
  const consegnato = await dallApp.prendi((m) => m.tipo === 'consegnato');
  esito(consegnato.id === 'p1' && consegnato.sessione === SESSIONE_A, 'l’app riceve «consegnato» solo dopo la conferma del Mac');
  const copia = sdk.registro.query.at(-1);
  esito(copia.resume === SESSIONE_A && copia.forkSession === true, 'la sessione fissata si continua in una copia (il file originale non si tocca)');
  const ev = await dallApp.prendi((m) => m.tipo === 'evento' && m.voce.tipo === 'risposta');
  esito(ev.voce.sessione === SESSIONE_A && /Ciao Claude/.test(ev.voce.testo), 'la risposta arriva all’app, sotto la stessa voce dell’elenco');
  esito((await dallApp.prendi((m) => m.tipo === 'evento' && m.voce.tipo === 'fine')).voce.sessione === SESSIONE_A, 'l’app sa quando Claude ha finito');

  manda({ tipo: 'messaggio', id: 'p2', testo: '[prova automatica] Chiedimi un permesso', sessione: SESSIONE_A });
  const perm = await dallApp.prendi((m) => m.tipo === 'evento' && m.voce.tipo === 'permesso');
  esito(perm.voce.strumento === 'Bash' && perm.voce.sessione === SESSIONE_A, 'la richiesta di permesso arriva all’app');
  manda({ tipo: 'permesso', id: perm.voce.permesso, scelta: 'no' });
  esito((await dallApp.prendi((m) => m.tipo === 'esito-permesso')).ok === true, 'l’app riceve l’esito del permesso');
  esito(/Permesso negato/.test((await dallApp.prendi((m) => m.tipo === 'evento' && m.voce.tipo === 'risposta')).voce.testo), 'il «no» dell’app ferma l’azione');

  // «Continua sul Mac»: la copia fatta dal telefono si aprirebbe nell'app Claude (qui è finta: si annota soltanto)
  await dallApp.prendi((m) => m.tipo === 'evento' && m.voce.tipo === 'fine');
  manda({ tipo: 'passa', sessione: SESSIONE_A });
  const passata = await dallApp.prendi((m) => m.tipo === 'passata');
  esito(passata.ok === true && passata.a === copia.sessionId && aperteFinte.at(-1) === copia.sessionId, '«Continua sul Mac» apre nell’app Claude la copia con i messaggi del telefono');
  manda({ tipo: 'passa', sessione: SESSIONE_B });
  const nonPassata = await dallApp.prendi((m) => m.tipo === 'passata' && m.sessione === SESSIONE_B);
  esito(nonPassata.ok === false && nonPassata.motivo === 'gia_sul_mac', 'una sessione mai toccata dal telefono non si passa: è già sul Mac');

  // Sessione spenta nell'app Claude (la B): si scrive direttamente, senza copia
  manda({ tipo: 'messaggio', id: 'p2b', testo: '[prova automatica] Diretto', sessione: SESSIONE_B });
  const diretto = await dallApp.prendi((m) => m.tipo === 'consegnato' && m.id === 'p2b');
  const opzB = sdk.registro.query.at(-1);
  esito(diretto.sessione === SESSIONE_B && opzB.resume === SESSIONE_B && !opzB.forkSession && !opzB.sessionId, 'in una sessione che l’app Claude non tiene accesa si scrive direttamente, senza copia');
  await dallApp.prendi((m) => m.tipo === 'evento' && m.voce.tipo === 'fine' && m.voce.sessione === SESSIONE_B);

  manda({ tipo: 'messaggio', id: 'p3', testo: '[prova automatica] Nuova', cartella: radice });
  const nuova = await dallApp.prendi((m) => m.tipo === 'consegnato' && m.id === 'p3');
  esito(/^[0-9a-f-]{36}$/.test(nuova.sessione ?? '') && nuova.sessione !== SESSIONE_A, 'una sessione nuova parte nella cartella scelta');

  const stato = await (await fetch(base + '/api/stato', { headers: { Authorization: 'Bearer ' + tokenApp } })).json();
  esito(stato.mac.collegato === true && stato.app === true, '/api/stato vede Mac e app');

  app.close();
  await attendi(300);
  const ripresa = new WebSocket(`${wsBase}/api/app`, { headers: { Authorization: 'Bearer ' + tokenApp } });
  const dopo = coda();
  ripresa.on('message', (d) => dopo.metti(JSON.parse(String(d))));
  await dopo.prendi((m) => m.tipo === 'collegato');
  ripresa.send(JSON.stringify({ tipo: 'riprendi', dopo: ev.seq - 1 }));
  esito((await dopo.prendi((m) => m.tipo === 'evento')).seq === ev.seq, 'l’app che si ricollega riprende gli eventi salvati');
  ripresa.close();
  ponte.ferma(); agente.ferma();
} catch (errore) {
  esito(false, 'prova interrotta: ' + errore.message);
} finally {
  for (const f of figli.reverse()) { try { f.stdin?.end(); f.kill(); } catch {} }
  await attendi(500);
  rmSync(temp, { recursive: true, force: true });
  console.log(fallite ? `${fallite} controlli falliti` : cloud ? 'Tutta la catena funziona con il Worker pubblicato.' : 'Tutta la catena funziona in locale.');
  process.exit(fallite ? 1 : 0);
}
