#!/usr/bin/env node
// Un «Claude Code» finto per provare l'app senza Claude vero: accende il programma del Mac (mac/agente.mjs) con un
// Agent SDK finto (scripts/sdk-finto.mjs), collegato al Worker di private/ponte.json con private/mac-token.
// Mostra due sessioni finte; risponde con un'eco e, a un messaggio con la parola «permesso», chiede un permesso finto.
// Non esegue niente. Attenzione: prende il posto del programma vero sul Mac finché è acceso. Ctrl-C per chiudere.
//   node scripts/finto-claude.mjs
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { avvia } from '../mac/agente.mjs';
import { sdkFinto, sessioniAppFinte, apriFinta, accesaFinta, pausaFinta } from './sdk-finto.mjs';

const radice = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(path.join(tmpdir(), 'finto-claude-'));
const { ferma } = await avvia({ sdk: sdkFinto(), radice, sessioniApp: sessioniAppFinte, apriNellApp: apriFinta, accesa: accesaFinta, pausa: pausaFinta, env: { ...process.env, AGENTE_FILE_TELEFONO: path.join(temp, 'telefono.json') }, log: (r) => process.stderr.write('[finto] ' + r + '\n') });
console.log('Claude finto acceso: nell’app compaiono due sessioni finte. Un messaggio con la parola «permesso» fa comparire una richiesta.');
const fine = () => { ferma(); rmSync(temp, { recursive: true, force: true }); setTimeout(() => process.exit(0), 200); };
process.on('SIGINT', fine); process.on('SIGTERM', fine);
