#!/usr/bin/env node
// Prova dell'app per l'Apple Watch nel simulatore: Worker in locale (wrangler dev) e Claude finto. Compila l'app,
// la installa nel simulatore dell'orologio, la apre sull'elenco e poi dentro una sessione con un permesso aperto, e
// salva le schermate. La chiave è una chiave di prova creata qui: quella vera non si usa. Niente audio: la chiamata
// vocale sull'orologio va provata sull'orologio vero.
//   node ios/prova-orologio.mjs [cartella-schermate]
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { creaAgente, creaPonte } from '../mac/agente.mjs';
import { sdkFinto, sessioniAppFinte, apriFinta, accesaFinta, pausaFinta, SESSIONE_A, SESSIONE_B } from '../scripts/sdk-finto.mjs';

const qui = path.dirname(fileURLToPath(import.meta.url)), radice = path.resolve(qui, '..');
const schermate = path.resolve(process.argv[2] ?? mkdtempSync(path.join(tmpdir(), 'claudevoce-orologio-')));
mkdirSync(schermate, { recursive: true });
const temp = mkdtempSync(path.join(tmpdir(), 'claudevoce-orologio-lavoro-'));
const attendi = (ms) => new Promise((ok) => setTimeout(ok, ms));
const sim = (...a) => execFileSync('xcrun', ['simctl', ...a], { encoding: 'utf8' });
const ID_APP = 'it.fabiolantermo.claudevoce.watchkitapp';
let esito = 1, ponte, agente, wrangler, fallite = 0;
const controllo = (ok, frase) => { console.log((ok ? 'PASS ' : 'FAIL ') + frase); if (!ok) fallite++; };
try {
  // Un simulatore di Apple Watch: quello acceso, altrimenti il primo disponibile (lo si accende).
  const elenco = JSON.parse(sim('list', 'devices', 'available', '-j')).devices;
  const orologi = Object.entries(elenco).filter(([k]) => /watchOS/i.test(k)).flatMap(([, v]) => v);
  let orologio = orologi.find((d) => d.state === 'Booted') ?? orologi[0];
  if (!orologio) {
    // Nessun simulatore di Apple Watch: se ne crea uno (Ultra, come l'orologio dell'utente) con il watchOS installato.
    const tipo = sim('list', 'devicetypes').split('\n').filter((r) => /Apple Watch Ultra/.test(r)).map((r) => r.match(/\((com\.apple[^)]+)\)/)?.[1]).filter(Boolean).at(0);
    const sistema = JSON.parse(sim('list', 'runtimes', '-j')).runtimes.filter((r) => /watchOS/.test(r.name) && r.isAvailable).at(-1)?.identifier;
    if (!tipo || !sistema) throw new Error('nessun simulatore di Apple Watch disponibile, e non si può crearne uno');
    orologio = { udid: sim('create', 'ClaudeVoce Apple Watch', tipo, sistema).trim(), name: 'ClaudeVoce Apple Watch (creato ora)', state: 'Shutdown' };
  }
  if (orologio.state !== 'Booted') { sim('boot', orologio.udid); sim('bootstatus', orologio.udid); }
  console.log('Simulatore: ' + orologio.name);

  const costruzione = path.join(tmpdir(), 'claudevoce-orologio-build');
  execFileSync('xcodebuild', ['-quiet', '-project', path.join(qui, 'ClaudeVoce.xcodeproj'), '-target', 'ClaudeVoceWatch', '-sdk', 'watchsimulator', '-configuration', 'Debug',
    'SYMROOT=' + path.join(costruzione, 'sym'), 'OBJROOT=' + path.join(costruzione, 'obj'), 'CODE_SIGNING_ALLOWED=NO', 'build'], { stdio: ['ignore', 'ignore', 'inherit'] });
  const app = path.join(costruzione, 'sym', 'Debug-watchsimulator', 'ClaudeVoceWatch.app');
  controllo(true, 'l’app per l’orologio si compila');

  const porta = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const tokenMac = randomBytes(32).toString('hex'), tokenApp = randomBytes(32).toString('hex');
  wrangler = spawn('npx', ['wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(porta), '--persist-to', path.join(temp, 'stato'), '--var', 'MAC_TOKEN:' + tokenMac, '--var', 'APP_TOKEN:' + tokenApp], { cwd: radice, stdio: 'ignore' });
  let pronto = false;
  for (let i = 0; i < 120 && !pronto; i++) { try { pronto = (await (await fetch(`http://127.0.0.1:${porta}/`)).text()) === 'ClaudeVoce\n'; } catch {} if (!pronto) await attendi(500); }
  if (!pronto) throw new Error('Worker in locale non partito');
  agente = creaAgente({ sdk: sdkFinto(), manda: (v) => ponte.manda(v), fileTelefono: path.join(temp, 'telefono.json'), sessioniApp: sessioniAppFinte, apriNellApp: apriFinta, accesa: accesaFinta, pausa: pausaFinta, sulMac: (id) => id === SESSIONE_B });
  ponte = creaPonte({ url: `ws://127.0.0.1:${porta}/api/mac`, tokenMac, agente, nome: 'Mac di prova' });
  ponte.avvia();
  for (let i = 0; i < 50 && !ponte.collegato; i++) await attendi(100);

  // Le richieste dell'orologio, come le farebbe l'app
  const chiedi = async (percorso, corpo) => { const r = await fetch(`http://127.0.0.1:${porta}/api/orologio/${percorso}`, { method: corpo ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + tokenApp }, ...(corpo ? { body: JSON.stringify(corpo) } : {}) }); return { stato: r.status, v: await r.json() }; };
  const el = await chiedi('elenco');
  controllo(el.stato === 200 && el.v.sessioni.map((s) => s.id).join() === [SESSIONE_A, SESSIONE_B].join() && el.v.mac.cartella === 'Mac di prova', 'l’orologio riceve l’elenco delle sessioni con una richiesta semplice');

  // Un messaggio dal «telefono» fa nascere un permesso nella sessione A
  const chat = new WebSocket(`ws://127.0.0.1:${porta}/api/app`, { headers: { Authorization: 'Bearer ' + tokenApp } });
  await new Promise((ok, no) => { chat.on('open', ok); chat.on('error', no); });
  chat.send(JSON.stringify({ tipo: 'messaggio', id: 'o1', testo: 'Chiedimi un permesso', sessione: SESSIONE_A }));
  let permesso;
  for (let i = 0; i < 40 && !permesso; i++) { await attendi(250); permesso = (await chiedi('eventi?dopo=0&sessione=' + SESSIONE_A)).v.eventi.find((e) => e.voce.tipo === 'permesso'); }
  controllo(!!permesso, 'la richiesta di permesso arriva all’orologio tra gli eventi');

  const avvia = (...argomenti) => { try { sim('terminate', orologio.udid, ID_APP); } catch {} sim('launch', orologio.udid, ID_APP, '-indirizzo', `ws://127.0.0.1:${porta}/api/app`, '-chiaveProva', tokenApp, ...argomenti); };
  sim('install', orologio.udid, app);
  avvia();
  await attendi(9000);
  sim('io', orologio.udid, 'screenshot', path.join(schermate, 'orologio-1-elenco.png'));
  avvia('-apriProva', SESSIONE_A);
  await attendi(9000);
  sim('io', orologio.udid, 'screenshot', path.join(schermate, 'orologio-2-sessione-permesso.png'));
  controllo(true, 'schermate dell’elenco e della sessione salvate (da guardare)');

  // «Consenti» dall'orologio: vale l'esito del Mac
  const si = await chiedi('permesso', { id: permesso.voce.permesso, scelta: 'si' });
  controllo(si.stato === 200 && si.v.ok === true, '«Consenti» dall’orologio arriva al Mac, che conferma');
  let risposta;
  for (let i = 0; i < 40 && !risposta; i++) { await attendi(250); risposta = (await chiedi('eventi?dopo=' + permesso.seq + '&sessione=' + SESSIONE_A)).v.eventi.find((e) => e.voce.tipo === 'risposta' && /Permesso ricevuto/.test(e.voce.testo)); }
  controllo(!!risposta, 'dopo il «Consenti» Claude va avanti e la risposta arriva all’orologio');
  const doppio = await chiedi('permesso', { id: permesso.voce.permesso, scelta: 'si' });
  controllo(doppio.stato === 503 && doppio.v.ok === false, 'un permesso già chiuso non si può dare due volte');
  await attendi(4000);
  sim('io', orologio.udid, 'screenshot', path.join(schermate, 'orologio-3-dopo-il-permesso.png'));
  // Una sessione senza permessi in sospeso: l'ultima risposta di Claude e il tasto «Parla»
  chat.send(JSON.stringify({ tipo: 'messaggio', id: 'o2', testo: 'Dimmi a che punto siamo', sessione: SESSIONE_B }));
  for (let i = 0, fine = false; i < 40 && !fine; i++) { await attendi(250); fine = (await chiedi('eventi?dopo=0&sessione=' + SESSIONE_B)).v.eventi.some((e) => e.voce.tipo === 'fine'); }
  avvia('-apriProva', SESSIONE_B);
  await attendi(9000);
  sim('io', orologio.udid, 'screenshot', path.join(schermate, 'orologio-4-sessione-parla.png'));
  // La scelta della voce: il catalogo arriva dal servizio, di base Sami di ElevenLabs
  const voci = await (await fetch(`http://127.0.0.1:${porta}/api/voce/preferenze`, { headers: { Authorization: 'Bearer ' + tokenApp } })).json();
  controllo(voci.scelta.fornitore === 'elevenlabs' && voci.voci.elevenlabs[0].nome === 'Sami' && voci.voci.openai[0].nome === 'Marin', 'il catalogo delle voci arriva all’orologio, con Sami di ElevenLabs già scelta');
  avvia('-apriProva', 'voci');
  await attendi(9000);
  sim('io', orologio.udid, 'screenshot', path.join(schermate, 'orologio-5-voci.png'));
  chat.close();
  esito = fallite ? 1 : 0;
} catch (e) {
  console.error('Prova interrotta: ' + e.message);
} finally {
  ponte?.ferma(); agente?.ferma(); wrangler?.kill();
  await attendi(300);
  rmSync(temp, { recursive: true, force: true });
  console.log(esito === 0 ? 'Prova dell’orologio: passata.' : 'Prova dell’orologio: NON passata.');
  console.log(`Schermate: ${schermate}`);
  process.exit(esito);
}
