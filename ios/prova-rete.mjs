#!/usr/bin/env node
// Compila sul Mac il codice di rete vero dell'app e lo prova con il Claude finto (Agent SDK finto, nessun Claude vero).
//   node ios/prova-rete.mjs           Worker in locale (wrangler dev), chiavi casuali usate solo qui
//   node ios/prova-rete.mjs --cloud   Worker pubblicato, con private/ (sostituisce per un momento il programma vero
//                                     sul Mac). Le chiavi non vengono mai stampate.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { creaAgente, creaPonte } from '../mac/agente.mjs';
import { sdkFinto, sessioniAppFinte, apriFinta, accesaFinta, pausaFinta } from '../scripts/sdk-finto.mjs';

const qui = path.dirname(fileURLToPath(import.meta.url)), radice = path.resolve(qui, '..');
const temp = mkdtempSync(path.join(tmpdir(), 'claudevoce-rete-'));
const cloud = process.argv.includes('--cloud');
const privato = (nome) => readFileSync(path.join(radice, 'private', nome), 'utf8').trim();
const attendi = (ms) => new Promise((ok) => setTimeout(ok, ms));
const portaLibera = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
let wrangler, ponte, agente, esito = 1;
try {
  const tokenMac = cloud ? privato('mac-token') : randomBytes(32).toString('hex'), tokenApp = cloud ? privato('app-token') : randomBytes(32).toString('hex');
  let base, wsBase;
  if (cloud) { const h = new URL(JSON.parse(privato('ponte.json')).url).host; base = 'https://' + h; wsBase = 'wss://' + h; }
  else {
    const porta = await portaLibera();
    wrangler = spawn('npx', ['wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(porta), '--persist-to', path.join(temp, 'stato'), '--var', 'MAC_TOKEN:' + tokenMac, '--var', 'APP_TOKEN:' + tokenApp], { cwd: radice, stdio: 'ignore' });
    base = `http://127.0.0.1:${porta}`; wsBase = `ws://127.0.0.1:${porta}`;
    let pronto = false;
    for (let i = 0; i < 120 && !pronto; i++) { try { pronto = (await (await fetch(base + '/')).text()) === 'ClaudeVoce\n'; } catch {} if (!pronto) await attendi(500); }
    if (!pronto) throw new Error('Worker in locale non partito');
  }
  agente = creaAgente({ sdk: sdkFinto(), manda: (v) => ponte.manda(v), fileTelefono: path.join(temp, 'telefono.json'), sessioniApp: sessioniAppFinte, apriNellApp: apriFinta, accesa: accesaFinta, pausa: pausaFinta });
  ponte = creaPonte({ url: `${wsBase}/api/mac`, tokenMac, agente, nome: 'Mac di prova' });
  ponte.avvia();
  for (let i = 0; i < 50 && !ponte.collegato; i++) await attendi(100);
  writeFileSync(path.join(temp, 'chiave'), tokenApp, { mode: 0o600 });
  const eseguibile = path.join(temp, 'prova-rete');
  execFileSync('xcrun', ['swiftc', '-parse-as-library', '-swift-version', '5', '-o', eseguibile,
    path.join(qui, 'ClaudeVoce/Conversazione.swift'), path.join(qui, 'ClaudeVoce/Collegamento.swift'), path.join(qui, 'prova-rete.swift')], { stdio: 'inherit' });
  // Con spawn (non execFileSync): il Claude finto qui dentro deve poter rispondere mentre l'app gira.
  esito = await new Promise((ok) => {
    const figlio = spawn(eseguibile, [path.join(temp, 'chiave'), temp, `${wsBase}/api/app`], { stdio: 'inherit' });
    const tempo = setTimeout(() => figlio.kill(), 180000);
    figlio.on('exit', (codice) => { clearTimeout(tempo); ok(codice === 0 ? 0 : 1); });
  });
} catch (e) {
  if (e.message && !e.status) console.error('Prova interrotta: ' + e.message);
} finally {
  ponte?.ferma(); agente?.ferma(); wrangler?.kill();
  await attendi(300);
  rmSync(temp, { recursive: true, force: true });
  process.exit(esito);
}
