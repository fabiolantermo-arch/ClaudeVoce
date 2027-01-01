#!/usr/bin/env node
// Prova dell'interfaccia nel simulatore: Worker in locale (wrangler dev) e Claude finto, poi la prova XCUITest, che apre
// l'app, sceglie una sessione, legge la cronologia, scrive, tocca «Consenti» su un permesso e il tasto della voce, e
// salva le schermate. Usare solo con il permesso dell'utente per il simulatore. La chiave dell'app deve già essere nel
// Portachiavi del simulatore: il Worker in locale usa la stessa (private/app-token), senza stamparla.
//   node ios/prova-simulatore.mjs [id-del-simulatore] [cartella-schermate]
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { creaAgente, creaPonte } from '../mac/agente.mjs';
import { sdkFinto, sessioniAppFinte, apriFinta, accesaFinta, pausaFinta, SESSIONE_B } from '../scripts/sdk-finto.mjs';

const qui = path.dirname(fileURLToPath(import.meta.url)), radice = path.resolve(qui, '..');
const simulatore = process.argv[2] ?? execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted'], { encoding: 'utf8' }).match(/\(([0-9A-F-]{36})\) \(Booted\)/)?.[1];
if (!simulatore) { console.error('Nessun simulatore acceso.'); process.exit(1); }
const schermate = path.resolve(process.argv[3] ?? mkdtempSync(path.join(tmpdir(), 'claudevoce-schermate-')));
mkdirSync(schermate, { recursive: true });
const temp = mkdtempSync(path.join(tmpdir(), 'claudevoce-sim-'));
const attendi = (ms) => new Promise((ok) => setTimeout(ok, ms));
const porta = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const tokenMac = randomBytes(32).toString('hex'), tokenApp = readFileSync(path.join(radice, 'private/app-token'), 'utf8').trim();
const wrangler = spawn('npx', ['wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(porta), '--persist-to', path.join(temp, 'stato'), '--var', 'MAC_TOKEN:' + tokenMac, '--var', 'APP_TOKEN:' + tokenApp], { cwd: radice, stdio: 'ignore' });
let esito = 1, ponte, agente;
try {
  let pronto = false;
  for (let i = 0; i < 120 && !pronto; i++) { try { pronto = (await (await fetch(`http://127.0.0.1:${porta}/`)).text()) === 'ClaudeVoce\n'; } catch {} if (!pronto) await attendi(500); }
  if (!pronto) throw new Error('Worker in locale non partito');
  agente = creaAgente({ sdk: sdkFinto(), manda: (v) => ponte.manda(v), fileTelefono: path.join(temp, 'telefono.json'), sessioniApp: sessioniAppFinte, apriNellApp: apriFinta, accesa: accesaFinta, pausa: pausaFinta, sulMac: (id) => id === SESSIONE_B });
  ponte = creaPonte({ url: `ws://127.0.0.1:${porta}/api/mac`, tokenMac, agente, nome: 'Mac di prova' });
  ponte.avvia();
  esito = await new Promise((ok) => {
    const x = spawn('xcodebuild', ['test', '-project', path.join(qui, 'ClaudeVoce.xcodeproj'), '-scheme', 'ClaudeVoce',
      '-destination', `platform=iOS Simulator,id=${simulatore}`, '-derivedDataPath', path.join(tmpdir(), 'claudevoce-sim-build'), '-quiet'],
    { stdio: 'inherit', env: { ...process.env, TEST_RUNNER_CLAUDEVOCE_SCHERMATE: schermate, TEST_RUNNER_CLAUDEVOCE_INDIRIZZO: `ws://127.0.0.1:${porta}/api/app` } });
    x.on('exit', (c) => ok(c === 0 ? 0 : 1));
  });
  console.log(esito === 0 ? 'Prova nel simulatore: passata.' : 'Prova nel simulatore: NON passata.');
} catch (e) {
  console.error('Prova interrotta: ' + e.message);
} finally {
  ponte?.ferma(); agente?.ferma(); wrangler.kill();
  await attendi(300);
  rmSync(temp, { recursive: true, force: true });
  console.log(`Schermate: ${schermate}`);
  process.exit(esito);
}
