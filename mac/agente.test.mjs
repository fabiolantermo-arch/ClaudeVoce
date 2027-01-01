// Prove del programma del Mac (mac/agente.mjs) con l'SDK finto: niente Claude vero, niente rete.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { creaAgente, creaPonte, cartellaAmmessa, pulisciUtente, riassunto, vociDa, pagina, leggiSessioniApp, alLavoroSulMac, statoSulMac, leggiProcessi, accesaNellAppClaude, daMettereInPausa, pausaNellAppClaude, testoErrore, accessoLungo, ripetizioniNascoste, LIMITI } from './agente.mjs';
import { writeFileSync } from 'node:fs';
import { sdkFinto, SESSIONE_A, SESSIONE_B } from '../scripts/sdk-finto.mjs';

const ID = /^[0-9a-f-]{36}$/;
// Il passaggio automatico all'app Claude resta fuori dalle prove, tranne in quella che lo prova (con un'app finta).
LIMITI.passaggioMs = 10 * 60000;
const attendi = (ms = 20) => new Promise((ok) => setTimeout(ok, ms));
function prepara({ sessioniApp = () => [{ id: SESSIONE_A, titolo: 'Fissata A', cwd: process.cwd(), ultimo: Date.now() - 180000, fissata: true, remota: true, laterale: false }], apriNellApp, sulMac = () => false, accesa = () => true, pausa = async () => false } = {}) {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'agente-'));
  const sdk = sdkFinto(), mandati = [], eventi = [], aperte = [];
  // Nelle prove l'app Claude non si apre mai davvero: si annota soltanto quale sessione si sarebbe aperta.
  const agente = creaAgente({ sdk, manda: (v) => mandati.push(v), fileTelefono: path.join(temp, 'telefono.json'), sessioniApp, sulMac, accesa, pausa, apriNellApp: apriNellApp ?? (async (id) => { aperte.push(id); return true; }) });
  agente.suEvento((p) => eventi.push(p.voce));
  const aspetta = async (cond) => { for (let i = 0; i < 100; i++) { const x = eventi.find(cond) ?? mandati.find(cond); if (x) return x; await attendi(); } throw new Error('non arrivato'); };
  return { temp, sdk, agente, mandati, eventi, aperte, aspetta, fine() { agente.ferma(); rmSync(temp, { recursive: true, force: true }); } };
}

test('l’elenco ha le sessioni dell’app Claude, con titolo, fissata, Controllo remoto e laterale', async () => {
  const p = prepara({ sulMac: (id) => (id === SESSIONE_B ? { lavora: true, passo: 'Bash: Lancia i test' } : false), accesa: (s) => s.id === SESSIONE_A, sessioniApp: () => [
    { id: SESSIONE_A, titolo: 'Fissata A', cwd: process.cwd(), ultimo: Date.now() - 180000, fissata: true, remota: true, laterale: false },
    { id: SESSIONE_B, titolo: 'Laterale B', cwd: path.join(os.homedir(), 'Documents'), ultimo: Date.now() - 3600000, fissata: false, remota: false, laterale: true },
  ] });
  try {
    await p.agente.gestisci({ tipo: 'elenco' });
    const e = p.mandati.at(-1);
    assert.equal(e.tipo, 'elenco');
    assert.deepEqual(e.sessioni.map((s) => s.id), [SESSIONE_A, SESSIONE_B], 'tutte e due: l’app sceglie cosa mostrare');
    assert.deepEqual(e.sessioni.map((s) => [s.fissata, s.remota, s.laterale]), [[true, true, false], [false, false, true]]);
    assert.deepEqual(e.sessioni.map((s) => s.alMac), [false, true], 'B sta lavorando sul Mac');
    assert.equal(e.sessioni[1].passo, 'Bash: Lancia i test', 'con il passo in corso'); assert.equal('passo' in e.sessioni[0], false);
    assert.equal(e.sessioni[0].titolo, 'Fissata A');
    assert.deepEqual(e.sessioni.map((s) => s.attiva), [true, false], 'il computer verde: accesa nell’app Claude sì, spenta no');
    assert.equal(e.sessioni[0].telefono, false);
  } finally { p.fine(); }
});

test('senza l’app Claude sul Mac l’elenco mostra tutte le sessioni, tranne quelle in cartelle non ammesse', async () => {
  const p = prepara({ sessioniApp: () => null });
  try {
    p.sdk.sessioni.set('0c0c0c0c-1111-4222-8333-444444444444', { sessionId: '0c0c0c0c-1111-4222-8333-444444444444', summary: 'tmp', cwd: os.tmpdir(), lastModified: Date.now() });
    await p.agente.gestisci({ tipo: 'elenco' });
    assert.deepEqual(p.mandati.at(-1).sessioni.map((s) => s.id), [SESSIONE_A, SESSIONE_B]);
    assert.equal(cartellaAmmessa(os.homedir()), false, 'la cartella Inizio stessa no');
    assert.equal(cartellaAmmessa(path.join(os.homedir(), 'Library')), false);
    // Le cartelle di lavoro dell'app Claude sì, il resto di Library no
    const casa = mkdtempSync(path.join(os.tmpdir(), 'casa-'));
    try {
      const lavoro = path.join(casa, 'Library', 'Application Support', 'Claude', 'scratch-workspaces', 'a', 'b', 'scratch-1');
      const altro = path.join(casa, 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
      mkdirSync(lavoro, { recursive: true }); mkdirSync(altro, { recursive: true });
      assert.equal(cartellaAmmessa(lavoro, casa), true, 'cartella di lavoro di una sessione senza progetto');
      assert.equal(cartellaAmmessa(path.join(casa, 'Library', 'Application Support', 'Claude', 'scratch-workspaces'), casa), false, 'la cartella madre no');
      assert.equal(cartellaAmmessa(altro, casa), false, 'i file dell’app Claude no');
      assert.equal(cartellaAmmessa(path.join(casa, 'Library', 'Application Support'), casa), false);
    } finally { rmSync(casa, { recursive: true, force: true }); }
    assert.equal(cartellaAmmessa('/etc'), false);
    assert.equal(cartellaAmmessa(path.join(os.homedir(), 'Documents')), true);
  } finally { p.fine(); }
});

test('le sessioni si leggono dai file dell’app Claude: niente archiviate né file rotti', () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'app-claude-'));
  try {
    const dir = path.join(temp, 'account', 'org'); mkdirSync(dir, { recursive: true }); mkdirSync(path.join(dir, 'waiting-input'));
    const scrivi = (nome, d) => writeFileSync(path.join(dir, nome), JSON.stringify(d));
    scrivi('local_1.json', { isStarred: true, isArchived: false, cliSessionId: SESSIONE_A, cwd: '/Users/x/a', title: 'Robottino3', lastActivityAt: 5 });
    scrivi('local_2.json', { isStarred: false, cliSessionId: SESSIONE_B, cwd: '/Users/x/b', title: 'Chat laterale', bridgeSessionIds: [], spawnedFrom: { sideSession: true }, lastActivityAt: 3 });
    scrivi('local_3.json', { isStarred: true, isArchived: true, cliSessionId: '0c0c0c0c-1111-4222-8333-444444444444', cwd: '/Users/x/b', title: 'Archiviata' });
    scrivi('local_6.json', { isStarred: false, cliSessionId: 'non-un-id', cwd: '/Users/x/b', title: 'Id sbagliato' });
    scrivi('local_4.json', '{rotto');
    writeFileSync(path.join(dir, 'waiting-input', 'local_5.json'), JSON.stringify({ isStarred: true, cliSessionId: SESSIONE_B, cwd: '/x', title: 'doppione' }));
    scrivi('local_1.json', { isStarred: true, isArchived: false, cliSessionId: SESSIONE_A, cwd: '/Users/x/a', title: 'Robottino3', lastActivityAt: 5, bridgeSessionIds: ['cse_1'], model: 'claude-opus-5-5', effort: 'high' });
    assert.deepEqual(leggiSessioniApp(temp).sort((a, b) => b.ultimo - a.ultimo), [
      { id: SESSIONE_A, titolo: 'Robottino3', cwd: '/Users/x/a', ultimo: 5, fissata: true, remota: true, laterale: false, programmata: '', creata: 0, modello: 'claude-opus-5-5', impegno: 'high', altriId: [] },
      { id: SESSIONE_B, titolo: 'Chat laterale', cwd: '/Users/x/b', ultimo: 3, fissata: false, remota: false, laterale: true, programmata: '', creata: 0, modello: '', impegno: '', altriId: [] },
    ]);
    assert.equal(leggiSessioniApp(path.join(temp, 'non-c-e')), null);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('si capisce se Claude sta lavorando a una sessione sul Mac, dalla fine della sua chat', () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'chat-'));
  try {
    const dir = path.join(temp, '-Users-x-progetto'); mkdirSync(dir);
    const scrivi = (...righe) => writeFileSync(path.join(dir, SESSIONE_A + '.jsonl'), righe.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const utente = (content) => ({ type: 'user', message: { role: 'user', content } });
    const claude = (stop_reason, content = [{ type: 'text', text: 'x' }]) => ({ type: 'assistant', message: { role: 'assistant', stop_reason, content } });
    const lavora = (opz) => alLavoroSulMac(SESSIONE_A, { cartella: temp, ...opz });
    scrivi(utente('ciao'), claude('end_turn'));
    assert.equal(lavora(), false, 'turno finito');
    scrivi(utente('ciao'), claude('tool_use', [{ type: 'tool_use', name: 'Bash' }]));
    assert.equal(lavora(), true, 'uno strumento in corso');
    scrivi(utente('ciao'), claude('tool_use'), utente([{ type: 'tool_result', content: 'ok' }]), { type: 'system', subtype: 'x' });
    assert.equal(lavora(), true, 'un risultato appena arrivato (le righe di servizio non contano)');
    scrivi(utente('ciao'), claude('end_turn'), { ...claude('tool_use'), isSidechain: true });
    assert.equal(lavora(), false, 'i sotto-agenti non contano');
    scrivi(utente('ciao'), claude('tool_use'), utente([{ type: 'text', text: '[Request interrupted by user]' }]));
    assert.equal(lavora(), false, 'interrotto dall’utente');
    scrivi(utente('ciao'), claude('tool_use'));
    assert.equal(lavora({ adesso: Date.now() + 16 * 60000 }), false, 'fermo da più di un quarto d’ora: non sta lavorando');
    // Un avviso (o un messaggio) rimasto senza seguito: dopo tre minuti non è più «sta lavorando»
    scrivi(utente('ciao'), claude('end_turn'), utente('<task-notification>finito</task-notification>'));
    assert.equal(lavora(), true, 'appena arrivato: Claude sta per rispondere');
    assert.equal(lavora({ adesso: Date.now() + 4 * 60000 }), false, 'senza seguito da quattro minuti: è ferma');
    scrivi(utente('ciao'), claude('tool_use'), utente([{ type: 'tool_result', content: 'ok' }]));
    assert.equal(lavora({ adesso: Date.now() + 4 * 60000 }), true, 'dopo il risultato di uno strumento invece si aspetta (un comando lungo tace)');
    // Il passo in corso: l'ultimo strumento del turno
    scrivi(utente('ciao'), claude('tool_use', [{ type: 'text', text: 'Guardo.' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Lancia i test' } }]), utente([{ type: 'tool_result', content: 'ok' }]));
    assert.deepEqual(statoSulMac(SESSIONE_A, { cartella: temp }), { lavora: true, passo: 'Bash: Lancia i test' });
    scrivi(claude('tool_use', [{ type: 'tool_use', name: 'Read', input: { file_path: '/x/vecchio.txt' } }]), claude('end_turn'), utente('nuova domanda'));
    assert.deepEqual(statoSulMac(SESSIONE_A, { cartella: temp }), { lavora: true, passo: '' }, 'gli strumenti del turno prima non contano');
    scrivi(utente('ciao'), claude('end_turn'));
    assert.deepEqual(statoSulMac(SESSIONE_A, { cartella: temp }), { lavora: false, passo: '' });
    assert.equal(alLavoroSulMac(SESSIONE_B, { cartella: temp }), false, 'chat che non c’è');
    assert.equal(alLavoroSulMac('../x', { cartella: temp }), false, 'id non valido');
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('la cronologia: testi dell’utente puliti, risposte, strumenti riassunti; a pagine', async () => {
  const p = prepara();
  try {
    await p.agente.gestisci({ tipo: 'cronologia', sessione: SESSIONE_A });
    const c = p.mandati.at(-1);
    assert.deepEqual(c.voci, [
      { ruolo: 'utente', testo: 'Quanti test ci sono nel progetto?' },
      { ruolo: 'claude', testo: 'Controllo subito.' },
      { ruolo: 'strumento', testo: 'Bash: Lancia i test' },
      { ruolo: 'claude', testo: 'Ci sono 20 test e passano tutti.' },
    ]);
    assert.equal(c.inizio, 0); assert.equal(c.totale, 4);
    await p.agente.gestisci({ tipo: 'cronologia', sessione: SESSIONE_B });
    assert.equal(p.mandati.at(-1).voci[0].testo, '/init', 'i comandi si vedono come /comando');
    const tante = Array.from({ length: 120 }, (_, i) => ({ ruolo: 'claude', testo: 'r' + i }));
    const ultima = pagina(tante), prima = pagina(tante, ultima.inizio);
    assert.equal(ultima.voci.length, LIMITI.vociPagina); assert.equal(ultima.voci.at(-1).testo, 'r119');
    assert.equal(prima.voci.at(-1).testo, 'r' + (ultima.inizio - 1));
    const grosse = Array.from({ length: 50 }, () => ({ ruolo: 'claude', testo: 'x'.repeat(3000) }));
    assert.ok(JSON.stringify(pagina(grosse).voci).length < LIMITI.byteRisposta, 'una pagina sta sempre in un messaggio');
  } finally { p.fine(); }
});

test('pulizia dei testi e riassunto degli strumenti', () => {
  assert.equal(pulisciUtente('Ciao<system-reminder>segreto</system-reminder>'), 'Ciao');
  assert.equal(pulisciUtente('<local-command-caveat>x</local-command-caveat>'), '');
  assert.equal(pulisciUtente('<command-name>/model</command-name><command-args>opus</command-args>'), '/model opus');
  assert.equal(riassunto('Read', { file_path: '/a/b/c.swift' }), 'Read: c.swift');
  assert.equal(riassunto('Grep', { pattern: 'TODO' }), 'Grep: TODO');
  const molti = vociDa(Array.from({ length: 12 }, (_, i) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: `/f${i}` } }] } })));
  assert.equal(molti.length, 1, 'gli strumenti di fila sono una voce sola');
  assert.match(molti[0].testo, /… e altri 4$/);
});

test('una sessione fissata si continua in una copia nascosta: nell’app resta la stessa voce', async () => {
  const p = prepara();
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm1', testo: 'Continua da qui', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'ricevuto', id: 'm1', sessione: SESSIONE_A });
    const opzioni = p.sdk.registro.query.at(-1), copia = opzioni.sessionId;
    assert.equal(opzioni.resume, SESSIONE_A); assert.equal(opzioni.forkSession, true); assert.match(copia, ID); assert.notEqual(copia, SESSIONE_A);
    assert.equal(opzioni.permissionMode, 'auto', 'senza scelta la modalità è «auto»');
    assert.deepEqual(opzioni.disallowedTools, ['AskUserQuestion']);
    const risposta = await p.aspetta((v) => v.tipo === 'risposta');
    assert.equal(risposta.sessione, SESSIONE_A, 'gli eventi portano l’id che vede l’app'); assert.match(risposta.testo, /Continua da qui/);
    await p.aspetta((v) => v.tipo === 'fine');
    // la cronologia della voce è quella della copia, con il messaggio del telefono
    await p.agente.gestisci({ tipo: 'cronologia', sessione: SESSIONE_A });
    assert.match(p.mandati.at(-1).voci.at(-1).testo, /Continua da qui/);
    assert.equal(p.mandati.at(-1).sessione, SESSIONE_A);
    // il messaggio dopo va nella stessa copia
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm2', testo: 'Ancora', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'ricevuto', id: 'm2', sessione: SESSIONE_A });
    assert.equal(p.sdk.registro.query.length, 1);
    // dopo lo spegnimento si riprende la copia direttamente, senza farne un’altra
    p.agente.ferma();
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm3', testo: 'Dopo', sessione: SESSIONE_A });
    assert.equal(p.sdk.registro.query.at(-1).resume, copia); assert.equal(p.sdk.registro.query.at(-1).forkSession, undefined);
    // la copia non compare nell’elenco: c’è solo la sessione fissata
    await p.agente.gestisci({ tipo: 'elenco' });
    assert.deepEqual(p.mandati.at(-1).sessioni.map((s) => s.id), [SESSIONE_A]);
    // se intanto la sessione è andata avanti sull’app Claude, si riparte da lì con una copia nuova
    p.agente.ferma();
    p.sdk.sessioni.get(SESSIONE_A).lastModified = Date.now() + 60000;
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm4', testo: 'Dal Mac', sessione: SESSIONE_A });
    assert.equal(p.sdk.registro.query.at(-1).resume, SESSIONE_A); assert.equal(p.sdk.registro.query.at(-1).forkSession, true);
    assert.notEqual(p.sdk.registro.query.at(-1).sessionId, copia);
  } finally { p.fine(); }
});

test('si capisce dai processi del Mac se l’app Claude tiene accesa una sessione', () => {
  const C = '0c0c0c0c-1111-4222-8333-444444444444', IO = 4242;
  const ps = [
    `  100     1 Mon Nov 16 14:03:55 2026     /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- /Users/x/Library/Application Support/Claude/claude-code/2.1/abc/claude.app/Contents/MacOS/claude --output-format stream-json --model=x`,
    `  101   100 Mon Nov 16 14:03:55 2026     /Users/x/Library/Application Support/Claude/claude-code/2.1/abc/claude.app/Contents/MacOS/claude --output-format stream-json --model=x`,
    `  200     1 Tue Nov 17 23:31:14 2026     /Users/x/Library/Application Support/Claude/claude-code/2.1/abc/claude.app/Contents/MacOS/claude --verbose --resume=${SESSIONE_A} --allowedTools=a,b`,
    `  300  ${IO} Tue Nov 17 23:40:00 2026     /Users/x/ClaudeVoce/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude --resume ${SESSIONE_B}`,
    `  400     1 Tue Nov 17 23:41:00 2026     claude --resume ${C}`,
    `  500     1 Tue Nov 17 10:00:00 2026     /usr/bin/vim appunti.txt`,
    'riga senza senso',
  ].join('\n');
  const pr = leggiProcessi(ps, IO);
  assert.deepEqual(pr.map((p) => [p.pid, p.id, p.appClaude]), [[100, null, true], [101, null, true], [200, SESSIONE_A, true], [400, C, false]], 'i figli di questo programma e gli altri processi non contano');
  const creata = new Date(2026, 10, 16, 14, 3, 57).getTime();   // due secondi dopo l'avvio del processo senza id
  const A = { id: SESSIONE_A, altriId: [], creata: 1, ultimo: 0 }, B = { id: SESSIONE_B, altriId: [], creata: 1, ultimo: 0 };
  const nata = { id: '0d0d0d0d-1111-4222-8333-444444444444', altriId: [], creata, ultimo: 0 };
  const tutte = [A, B, nata];
  assert.equal(accesaNellAppClaude(A, tutte, pr), true, 'processo con il suo id');
  assert.equal(accesaNellAppClaude(B, tutte, pr), false, 'nessun processo (quello del telefono non conta): spenta');
  assert.equal(accesaNellAppClaude(nata, tutte, pr), true, 'processo senza id nato insieme alla sessione');
  assert.equal(accesaNellAppClaude({ id: 'x', altriId: [C], creata: 1, ultimo: 0 }, tutte, pr), true, 'anche con un id precedente, o aperta nel terminale');
  assert.equal(accesaNellAppClaude(B, tutte, null), true, 'se i processi non si riescono a leggere, nel dubbio è accesa');
  // Un processo dell'app Claude che non si sa di chi sia: le sessioni usate da poco si considerano accese
  const adesso = 10 * 3600000;
  const senzaNata = [A, B];
  assert.equal(accesaNellAppClaude({ ...B, ultimo: adesso - 60000 }, senzaNata, pr, adesso), true, 'usata un minuto fa: nel dubbio accesa');
  assert.equal(accesaNellAppClaude({ ...B, ultimo: adesso - 10 * 60000 }, senzaNata, pr, adesso), false, 'ferma da dieci minuti: spenta (prima il dubbio durava un’ora e nascevano copie)');
});

test('pausa di una sessione accesa nell’app Claude: solo se è ferma, dell’app, senza comandi in sottofondo', async () => {
  const C = '0c0c0c0c-1111-4222-8333-444444444444';
  const bin = '/Users/x/Library/Application Support/Claude/claude-code/2.1/abc/claude.app/Contents/MacOS/claude';
  const riga = (pid, ppid, comando) => `  ${pid}  ${ppid} Tue Nov 17 23:31:14 2026     ${comando}`;
  const ps = (extra = []) => leggiProcessi([
    riga(200, 1, `/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- ${bin} --verbose --resume=${SESSIONE_A}`),
    riga(201, 200, `${bin} --verbose --resume=${SESSIONE_A}`),
    riga(300, 1, `/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- ${bin} --resume=${SESSIONE_B}`),
    riga(301, 300, `${bin} --resume=${SESSIONE_B}`),
    riga(302, 301, '/bin/zsh -c npm run dev'),
    riga(400, 1, `claude --resume ${C}`),
    ...extra,
  ].join('\n'), 4242);
  const adesso = 10 * 3600000, vecchia = adesso - 5 * 60000;
  const A = { id: SESSIONE_A, altriId: [], creata: 1, ultimo: vecchia }, B = { id: SESSIONE_B, altriId: [], creata: 1, ultimo: vecchia };
  assert.equal(daMettereInPausa(A, ps(), { adesso }), 201, 'ferma e senza figli: si ferma il processo vero, non l’aiutante');
  assert.equal(daMettereInPausa(B, ps(), { adesso }), null, 'ha un comando in sottofondo: non si tocca');
  assert.equal(daMettereInPausa(A, ps(), { adesso, occupata: true }), null, 'Claude ci sta lavorando o aspetta una risposta: non si tocca');
  assert.equal(daMettereInPausa({ ...A, ultimo: adesso - 5000 }, ps(), { adesso }), null, 'usata cinque secondi fa: non si tocca');
  assert.equal(daMettereInPausa({ id: C, altriId: [], creata: 1, ultimo: vecchia }, ps(), { adesso }), null, 'tenuta da un terminale: non è dell’app Claude');
  assert.equal(daMettereInPausa({ id: '0d0d0d0d-1111-4222-8333-444444444444', altriId: [], creata: 1, ultimo: vecchia }, ps(), { adesso }), null, 'già spenta');
  assert.equal(daMettereInPausa(A, null, { adesso }), null, 'processi non leggibili');
  assert.equal(daMettereInPausa(A, ps([riga(202, 1, `${bin} --resume=${SESSIONE_A}`)]), { adesso }), null, 'due processi veri: situazione strana, non si tocca');
  // Il giro intero, con un segnale finto: si manda una sola interruzione e si aspetta che il processo sparisca
  const segnali = []; let vivo = true;
  const leggi = () => (vivo ? ps() : ps().filter((p) => p.id !== SESSIONE_A));
  assert.deepEqual(await pausaNellAppClaude(A, { leggi, segnale: (pid) => { segnali.push(pid); vivo = false; }, adesso: () => adesso }), { ok: true });
  assert.deepEqual(segnali, [201]);
  // Se non si spegne non si insiste: niente segnali più forti, si rinuncia
  const altri = [];
  assert.deepEqual(await pausaNellAppClaude(A, { leggi: () => ps(), segnale: (pid) => altri.push(pid), attesaMs: 700, adesso: () => adesso }), { ok: false, motivo: 'non_si_e_spenta' });
  assert.deepEqual(altri, [201], 'un solo segnale');
  assert.deepEqual(await pausaNellAppClaude(A, { leggi: () => ps(), occupata: () => true, segnale: () => { throw new Error('non deve succedere'); }, adesso: () => adesso }), { ok: false, motivo: 'occupata' });
  assert.deepEqual(await pausaNellAppClaude(B, { leggi: () => ps(), adesso: () => adesso }), { ok: false, motivo: 'sottofondo' });
  // al lavoro con un comando in corso: si aspetta («occupata»), non si fa una copia («sottofondo»)
  assert.deepEqual(await pausaNellAppClaude(B, { leggi: () => ps(), occupata: () => true, adesso: () => adesso }), { ok: false, motivo: 'occupata' });
});

test('sessione accesa ma ferma sul Mac: si mette in pausa e poi ci si scrive direttamente; se la pausa non riesce, copia', async () => {
  let accesa = true, pausaRiesce = true; const pause = [];
  const vecchio = LIMITI.direttaMs; LIMITI.direttaMs = 40;
  const p = prepara({ accesa: () => accesa, pausa: async (s) => { pause.push(s.id); if (pausaRiesce) accesa = false; return pausaRiesce; } });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'z1', testo: 'Dopo la pausa', sessione: SESSIONE_A });
    assert.deepEqual(pause, [SESSIONE_A]);
    let o = p.sdk.registro.query.at(-1);
    assert.equal(o.resume, SESSIONE_A); assert.equal(o.forkSession, undefined); assert.equal(p.agente.copie.size, 0, 'niente copia');
    await p.aspetta((v) => v.tipo === 'fine');
    for (let i = 0; i < 50 && p.agente.vive.size; i++) await attendi();
    // di nuovo accesa, e stavolta la pausa non riesce (Claude lavora sul Mac): copia, e la chat lo dice
    accesa = true; pausaRiesce = false;
    await p.agente.gestisci({ tipo: 'messaggio', id: 'z2', testo: 'Mac occupato', sessione: SESSIONE_A });
    assert.deepEqual(pause, [SESSIONE_A, SESSIONE_A]);
    o = p.sdk.registro.query.at(-1);
    assert.equal(o.forkSession, true); assert.equal(p.agente.copie.get(SESSIONE_A), o.sessionId);
    assert.ok(p.eventi.some((e) => e.tipo === 'aggiornamento' && /continuo in una copia/.test(e.testo)));
    await p.aspetta((v) => v.tipo === 'fine' && p.eventi.filter((e) => e.tipo === 'fine').length === 2);
  } finally { LIMITI.direttaMs = vecchio; p.fine(); }
});

test('una copia di cui Claude Code non sa dire la cartella si continua lo stesso, nella cartella dell’originale', async () => {
  const p = prepara();   // A è accesa sul Mac e la pausa non riesce: il telefono ne fa una copia
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'k1', testo: 'Primo', sessione: SESSIONE_A });
    await p.aspetta((v) => v.tipo === 'fine');
    const copia = p.agente.copie.get(SESSIONE_A);
    assert.ok(copia);
    delete p.sdk.sessioni.get(copia).cwd;
    // il programma del Mac riparte: la copia non è più accesa, e di lei non si sa la cartella
    const mandati = [];
    const dopo = creaAgente({ sdk: p.sdk, manda: (v) => mandati.push(v), fileTelefono: path.join(p.temp, 'telefono.json'), accesa: () => true, pausa: async () => false,
      sessioniApp: () => [{ id: SESSIONE_A, titolo: 'Fissata A', cwd: process.cwd(), ultimo: Date.now() - 180000, fissata: true, remota: true, laterale: false }] });
    try {
      await dopo.gestisci({ tipo: 'messaggio', id: 'k2', testo: 'Secondo', sessione: SESSIONE_A });
      assert.deepEqual(mandati.at(-1), { tipo: 'ricevuto', id: 'k2', sessione: SESSIONE_A }, 'niente «cartella non ammessa»');
      const o = p.sdk.registro.query.at(-1);
      assert.equal(o.resume, copia); assert.equal(o.cwd, process.cwd());
    } finally { dopo.ferma(); }
  } finally { p.fine(); }
});

test('elenco: una copia superata o una sessione archiviata sul Mac non tornano come seconda riga', async () => {
  const C = '0c0c0c0c-1111-4222-8333-444444444444', D = '0d0d0d0d-1111-4222-8333-444444444444';
  const temp = mkdtempSync(path.join(os.tmpdir(), 'agente-'));
  try {
    // B è una copia passata al Mac e poi superata da C (anche lei passata); D è stata passata e poi archiviata sul Mac
    writeFileSync(path.join(temp, 'telefono.json'), JSON.stringify({ nuove: [], copie: {}, passate: {
      [SESSIONE_B]: { da: SESSIONE_A, titolo: 'LOOI', quando: 1 }, [C]: { da: SESSIONE_B, titolo: 'LOOI', quando: 2 }, [D]: { da: null, titolo: 'Vecchia', quando: 3 } } }));
    const sdk = sdkFinto(), mandati = [];
    for (const id of [C, D]) sdk.sessioni.set(id, { sessionId: id, summary: 'x', cwd: process.cwd(), lastModified: Date.now() });
    const app = [{ id: C, titolo: 'LOOI', cwd: process.cwd(), ultimo: Date.now(), fissata: true, remota: false, laterale: false }];
    Object.defineProperty(app, 'archiviate', { value: new Set([SESSIONE_A, SESSIONE_B, D]), enumerable: false });
    const agente = creaAgente({ sdk, manda: (v) => mandati.push(v), fileTelefono: path.join(temp, 'telefono.json'), sessioniApp: () => app, accesa: () => false, pausa: async () => false });
    await agente.gestisci({ tipo: 'elenco' });
    assert.deepEqual(mandati.at(-1).sessioni.map((x) => x.id), [C], 'una sola LOOI: quella viva');
    // senza sapere delle archiviate, la copia superata resta comunque fuori
    const app2 = [...app];
    const agente2 = creaAgente({ sdk, manda: (v) => mandati.push(v), fileTelefono: path.join(temp, 'telefono.json'), sessioniApp: () => app2, accesa: () => false, pausa: async () => false });
    await agente2.gestisci({ tipo: 'elenco' });
    assert.deepEqual(mandati.at(-1).sessioni.map((x) => x.id).sort(), [C, D].sort());
    agente.ferma(); agente2.ferma();
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('una copia ferma, superata dalla sessione vera del Mac, si lascia: cronologia e messaggi tornano alla sessione vera', async () => {
  let accesa = true;
  const p = prepara({ accesa: () => accesa });
  const vecchia = LIMITI.direttaMs; LIMITI.direttaMs = 30;
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'c1', testo: 'Nella copia', sessione: SESSIONE_A });
    await p.aspetta((v) => v.tipo === 'fine');
    const copia = p.agente.copie.get(SESSIONE_A);
    assert.equal(p.agente.vive.get(SESSIONE_A).id, copia, 'la copia resta accesa qui');
    // sul Mac la sessione vera va avanti
    p.sdk.messaggi.get(SESSIONE_A).push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Scritto dal Mac dopo la copia.' }] }, parent_tool_use_id: null });
    p.sdk.sessioni.get(SESSIONE_A).lastModified = Date.now() + 5000;
    await p.agente.gestisci({ tipo: 'cronologia', sessione: SESSIONE_A });
    assert.ok(p.mandati.at(-1).voci.some((v) => /Scritto dal Mac dopo la copia/.test(v.testo)), 'il telefono vede quello che è stato scritto sul Mac');
    assert.equal(p.agente.vive.size, 0, 'e la copia superata è spenta');
    accesa = false;
    await p.agente.gestisci({ tipo: 'messaggio', id: 'c2', testo: 'Di nuovo nella vera', sessione: SESSIONE_A });
    const o = p.sdk.registro.query.at(-1);
    assert.equal(o.resume, SESSIONE_A); assert.equal(o.forkSession, undefined, 'il messaggio dopo va nella sessione vera');
  } finally { LIMITI.direttaMs = vecchia; p.fine(); }
});

test('un processo dell’app Claude senza nome non fa risultare accesa una sessione aperta con «Continua sul Mac»', () => {
  const adesso = 10 * 3600000, S = { id: SESSIONE_A, altriId: [], creata: adesso - 600000, ultimo: adesso - 60000 };
  const ignoto = [{ pid: 5, avvio: 1, id: null, appClaude: true, aiutante: false, figli: 0 }];
  assert.equal(accesaNellAppClaude(S, [S], ignoto, adesso), true, 'per prudenza, una sessione qualsiasi usata da poco sì');
  assert.equal(accesaNellAppClaude(S, [S], ignoto, adesso, { importata: true }), false, 'ma una aperta col collegamento no: l’app la riprende sempre per nome');
});

test('un lavoro in sottofondo: finita la risposta la sessione risulta ancora al lavoro, fino alla fine vera', async () => {
  const p = prepara({ accesa: () => false });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 's1', testo: 'Fai una revisione in sottofondo', sessione: SESSIONE_A });
    await p.aspetta((v) => v.tipo === 'permesso');
    assert.ok(p.eventi.some((e) => e.tipo === 'risposta' && /avviato la revisione/.test(e.testo)), 'la prima risposta è arrivata');
    assert.equal(p.eventi.some((e) => e.tipo === 'fine'), false, 'ma non si dice «finito»: l’agente in sottofondo lavora ancora');
    assert.ok(p.eventi.some((e) => e.tipo === 'aggiornamento' && /In sottofondo: Revisione finta · Read/.test(e.testo)), 'e la chat dice che cosa sta facendo');
    await p.agente.gestisci({ tipo: 'elenco' });
    let voce = p.mandati.at(-1).sessioni.find((x) => x.id === SESSIONE_A);
    assert.equal(voce.lavora, true, 'il cerchietto gira'); assert.equal(voce.attesa, true);
    assert.equal(p.agente.vive.size, 1, 'e la sessione scritta direttamente non si rilascia a metà lavoro');
    await p.agente.gestisci({ tipo: 'permesso', id: p.eventi.find((e) => e.tipo === 'permesso').permesso, scelta: 'si' });
    await p.aspetta((v) => v.tipo === 'risposta' && /Revisione finita/.test(v.testo));
    await p.aspetta((v) => v.tipo === 'fine');
    await p.agente.gestisci({ tipo: 'elenco' });
    voce = p.mandati.at(-1).sessioni.find((x) => x.id === SESSIONE_A);
    assert.equal(voce.lavora, false, 'alla fine vera si ferma');
  } finally { p.fine(); }
});

test('modalità dei permessi e modello: si scelgono dal telefono, valgono subito e restano per la sessione', async () => {
  const p = prepara({ accesa: () => false, sessioniApp: () => [{ id: SESSIONE_A, titolo: 'Fissata A', cwd: process.cwd(), ultimo: Date.now() - 180000, fissata: true, remota: true, laterale: false, modello: 'claude-opus-5-5', impegno: 'high' }] });
  const vecchia = LIMITI.direttaMs; LIMITI.direttaMs = 30;
  try {
    await p.agente.gestisci({ tipo: 'elenco' });
    let voce = p.mandati.at(-1).sessioni[0];
    assert.deepEqual([voce.modo, voce.modello, voce.impegno, voce.daPassare], ['auto', 'claude-opus-5-5', 'high', false], 'senza scelta: «auto», e modello e impegno che la sessione ha sul Mac');
    // sessione spenta: la scelta vale dal prossimo messaggio
    await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, modo: 'acceptEdits' });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'impostata', sessione: SESSIONE_A, modo: 'acceptEdits', modello: 'claude-opus-5-5', impegno: 'high', ok: true });
    await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, impegno: 'low' });
    await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, modello: 'claude-haiku-5-5' });
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm1', testo: 'lento', sessione: SESSIONE_A });
    const o = p.sdk.registro.query.at(-1);
    assert.equal(o.permissionMode, 'acceptEdits'); assert.equal(o.model, 'claude-haiku-5-5'); assert.equal(o.effort, 'low');
    await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, impegno: 'medium' });
    assert.deepEqual(p.sdk.registro.impostazioni.at(-1), [SESSIONE_A, { effortLevel: 'medium' }], 'a sessione accesa l’impegno cambia subito');
    assert.equal(p.mandati.at(-1).impegno, 'medium');
    // sessione accesa: il cambio va subito a Claude Code
    await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, modo: 'plan', modello: 'claude-sonnet-5-5' });
    assert.deepEqual(p.sdk.registro.modi.at(-1), [SESSIONE_A, 'plan']); assert.deepEqual(p.sdk.registro.modelli.at(-1), [SESSIONE_A, 'claude-sonnet-5-5']);
    assert.equal(p.mandati.at(-1).ok, true);
    // modalità e modelli fuori elenco non passano
    for (const sbagliata of [{ modo: 'dontAsk' }, { modo: 'tutto' }, { modello: 'gpt-x' }, { impegno: 'massimo' }, {}]) {
      await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, ...sbagliata });
      assert.deepEqual([p.mandati.at(-1).ok, p.mandati.at(-1).motivo, p.mandati.at(-1).modo], [false, 'scelta_non_valida', 'plan']);
    }
    // «ignora i permessi»: a metà lavoro no; a sessione ferma la si spegne, e riparte avviata apposta
    await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, modo: 'bypassPermissions' });
    assert.deepEqual([p.mandati.at(-1).ok, p.mandati.at(-1).motivo, p.mandati.at(-1).modo], [false, 'al_lavoro', 'plan'], 'la sessione sta lavorando («lento»)');
    p.agente.vive.get(SESSIONE_A).lavora = false;
    await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, modo: 'bypassPermissions' });
    assert.deepEqual([p.mandati.at(-1).ok, p.mandati.at(-1).modo, p.agente.vive.size], [true, 'bypassPermissions', 0]);
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm3', testo: 'Ciao', sessione: SESSIONE_A });
    assert.deepEqual([p.sdk.registro.query.at(-1).permissionMode, p.sdk.registro.query.at(-1).allowDangerouslySkipPermissions], ['bypassPermissions', true]);
    assert.equal(p.sdk.registro.query.at(-2).allowDangerouslySkipPermissions, undefined, 'nelle altre modalità la sessione non parte mai con quel permesso');
    await p.agente.gestisci({ tipo: 'imposta', sessione: SESSIONE_A, modo: 'plan', modello: 'claude-sonnet-5-5' });
    await p.agente.gestisci({ tipo: 'imposta', sessione: '0d0d0d0d-1111-4222-8333-444444444444', modo: 'auto' });
    assert.equal(p.mandati.at(-1).motivo, 'sessione_sconosciuta');
    // resta salvata: un agente riavviato la ritrova
    const dopo = creaAgente({ sdk: p.sdk, manda: (v) => p.mandati.push(v), fileTelefono: path.join(p.temp, 'telefono.json'), sessioniApp: () => [], accesa: () => false, pausa: async () => false });
    assert.deepEqual(dopo.scelte.get(SESSIONE_A), { modo: 'plan', modello: 'claude-sonnet-5-5', impegno: 'medium' });
    // una sessione nuova nasce già con la scelta fatta nell'app
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm2', testo: 'Ciao', cartella: process.cwd(), modo: 'auto', modello: 'claude-fable-5-2', impegno: 'high' });
    const n = p.sdk.registro.query.at(-1);
    assert.equal(n.permissionMode, 'auto'); assert.equal(n.model, 'claude-fable-5-2'); assert.equal(n.effort, 'high');
    await p.agente.gestisci({ tipo: 'elenco' });
    voce = p.mandati.at(-1).sessioni.find((x) => x.id === n.sessionId);
    assert.deepEqual([voce.modo, voce.modello, voce.daPassare], ['auto', 'claude-fable-5-2', true], 'e, nata dal telefono, sul Mac arriva solo con «Continua sul Mac»');
  } finally { LIMITI.direttaMs = vecchia; p.fine(); }
});

test('sessione occupata sul Mac: niente copia, il messaggio aspetta che si liberi e poi va nella sessione vera', async () => {
  let accesa = true, libera = false; const pause = [];
  const vecchi = { ogni: LIMITI.attesaMacOgniMs, max: LIMITI.attesaMacMs, diretta: LIMITI.direttaMs };
  LIMITI.attesaMacOgniMs = 25; LIMITI.direttaMs = 40;
  const p = prepara({ accesa: () => accesa, pausa: async (s) => { pause.push(s.id); if (!libera) return { ok: false, motivo: 'occupata' }; accesa = false; return { ok: true }; } });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'q1', testo: 'Quando hai finito', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'ricevuto', id: 'q1', sessione: SESSIONE_A }, 'il telefono sa subito che il Mac l’ha preso');
    assert.equal(p.sdk.registro.query.length, 0, 'ma non parte niente: né copia né scrittura');
    assert.equal(p.agente.copie.size, 0);
    assert.ok(p.eventi.some((e) => e.tipo === 'aggiornamento' && /parte appena si libera/.test(e.testo)), 'la chat dice che aspetta');
    await p.agente.gestisci({ tipo: 'messaggio', id: 'q2', testo: 'E poi anche questo', sessione: SESSIONE_A });
    assert.equal(p.agente.inAttesa.get(SESSIONE_A).messaggi.length, 2, 'un secondo messaggio si accoda dietro');
    assert.equal(p.eventi.filter((e) => /parte appena si libera/.test(e.testo ?? '')).length, 1, 'senza ripetere l’avviso');
    await attendi(120);
    assert.equal(p.sdk.registro.query.length, 0, 'finché è occupata non parte');
    // il Mac finisce: al controllo dopo la sessione si libera e i messaggi partono, nella sessione vera
    libera = true;
    await p.aspetta((v) => v.tipo === 'risposta' && /E poi anche questo/.test(v.testo));
    const o = p.sdk.registro.query.at(-1);
    assert.equal(p.sdk.registro.query.length, 1); assert.equal(o.resume, SESSIONE_A); assert.equal(o.forkSession, undefined); assert.equal(p.agente.copie.size, 0);
    assert.equal(p.agente.inAttesa.size, 0);
    const testi = (await p.sdk.getSessionMessages(SESSIONE_A)).filter((m) => m.type === 'user').map((m) => m.message.content);
    assert.deepEqual(testi.slice(-2), ['Quando hai finito', 'E poi anche questo'], 'tutti e due, in ordine, nella sessione del Mac');
    // se resta occupata troppo a lungo il messaggio si scarta, e lo si dice (mai farlo sparire in silenzio)
    for (let i = 0; i < 50 && p.agente.vive.size; i++) await attendi();
    accesa = true; libera = false; LIMITI.attesaMacMs = 60;
    await p.agente.gestisci({ tipo: 'messaggio', id: 'q3', testo: 'Questo non partirà', sessione: SESSIONE_A });
    await p.aspetta((v) => v.tipo === 'fine' && /rimasta occupata troppo a lungo/.test(v.testo ?? ''));
    assert.equal(p.agente.inAttesa.size, 0); assert.equal(p.sdk.registro.query.length, 1);
    // «interrompi» annulla un messaggio che sta aspettando
    LIMITI.attesaMacMs = vecchi.max;
    await p.agente.gestisci({ tipo: 'messaggio', id: 'q4', testo: 'Da annullare', sessione: SESSIONE_A });
    await p.agente.gestisci({ tipo: 'interrompi', sessione: SESSIONE_A });
    assert.equal(p.agente.inAttesa.size, 0);
    assert.ok(p.eventi.some((e) => e.tipo === 'fine' && /annullato/.test(e.testo ?? '')));
  } finally { LIMITI.attesaMacOgniMs = vecchi.ogni; LIMITI.attesaMacMs = vecchi.max; LIMITI.direttaMs = vecchi.diretta; p.fine(); }
});

test('processo dell’app Claude non riconosciuto e sessione usata da poco: niente copia, il messaggio aspetta e poi va nella sessione vera', async () => {
  // Il caso del 30 e 31 dicembre 2026 (sessione Casa): accesa solo per il dubbio, nessun processo suo da mettere in pausa.
  let accesa = true;
  const vecchi = { ogni: LIMITI.attesaMacOgniMs, diretta: LIMITI.direttaMs };
  LIMITI.attesaMacOgniMs = 25; LIMITI.direttaMs = 40;
  const p = prepara({ accesa: () => accesa, pausa: async () => ({ ok: false, motivo: 'spenta' }) });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'g1', testo: 'Nel dubbio aspetto', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'ricevuto', id: 'g1', sessione: SESSIONE_A });
    assert.equal(p.sdk.registro.query.length, 0, 'nessuna copia'); assert.equal(p.agente.copie.size, 0);
    accesa = false; // passato il dubbio
    await p.aspetta((v) => v.tipo === 'risposta' && /Nel dubbio aspetto/.test(v.testo));
    const o = p.sdk.registro.query.at(-1);
    assert.equal(o.resume, SESSIONE_A); assert.equal(o.forkSession, undefined); assert.equal(p.agente.copie.size, 0, 'scritto nella sessione vera');
  } finally { LIMITI.attesaMacOgniMs = vecchi.ogni; LIMITI.direttaMs = vecchi.diretta; p.fine(); }
});

test('sessione spenta nell’app Claude: il telefono ci scrive direttamente, senza copia, e la rilascia a fine risposta', async () => {
  let accesa = false;
  const vecchio = LIMITI.direttaMs; LIMITI.direttaMs = 40;
  const p = prepara({ accesa: () => accesa });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'd1', testo: 'Diretto', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'ricevuto', id: 'd1', sessione: SESSIONE_A });
    let o = p.sdk.registro.query.at(-1);
    assert.equal(o.resume, SESSIONE_A); assert.equal(o.forkSession, undefined); assert.equal(o.sessionId, undefined, 'nessuna copia: si riprende la sessione stessa');
    assert.equal(p.agente.copie.size, 0);
    assert.equal(o.permissionMode, 'auto', 'senza scelta la modalità è «auto»');
    await p.aspetta((v) => v.tipo === 'fine');
    assert.match((await p.sdk.getSessionMessages(SESSIONE_A)).at(-1).message.content[0].text, /Diretto/, 'la risposta è nella sessione originale');
    assert.equal(p.eventi.some((e) => e.tipo === 'aggiornamento' && /copia/.test(e.testo)), false);
    // finita la risposta la sessione si rilascia: il messaggio dopo la riprende da capo, rileggendo tutto
    for (let i = 0; i < 50 && p.agente.vive.size; i++) await attendi();
    assert.equal(p.agente.vive.size, 0, 'rilasciata');
    await p.agente.gestisci({ tipo: 'messaggio', id: 'd2', testo: 'Ancora diretto', sessione: SESSIONE_A });
    assert.equal(p.sdk.registro.query.length, 2); assert.equal(p.sdk.registro.query.at(-1).resume, SESSIONE_A); assert.equal(p.sdk.registro.query.at(-1).forkSession, undefined);
    await p.aspetta((v) => v.tipo === 'fine' && p.eventi.filter((e) => e.tipo === 'fine').length === 2);
    // «Continua sul Mac» non serve: è già tutto nella sessione del Mac
    await p.agente.gestisci({ tipo: 'passa', sessione: SESSIONE_A });
    assert.equal(p.mandati.at(-1).motivo, 'gia_sul_mac');
    for (let i = 0; i < 50 && p.agente.vive.size; i++) await attendi();
    // ora sul Mac la sessione è accesa: si torna alla copia, e la chat lo dice
    accesa = true;
    await p.agente.gestisci({ tipo: 'messaggio', id: 'd3', testo: 'Mac acceso', sessione: SESSIONE_A });
    o = p.sdk.registro.query.at(-1);
    assert.equal(o.resume, SESSIONE_A); assert.equal(o.forkSession, true); assert.match(o.sessionId, ID);
    assert.equal(p.agente.copie.get(SESSIONE_A), o.sessionId);
    assert.ok(p.eventi.some((e) => e.tipo === 'aggiornamento' && e.sessione === SESSIONE_A && /continuo in una copia/.test(e.testo)), 'la chat dice che è una copia');
    await p.aspetta((v) => v.tipo === 'fine' && p.eventi.filter((e) => e.tipo === 'fine').length === 3);
  } finally { LIMITI.direttaMs = vecchio; p.fine(); }
});

test('senza l’app Claude (sessioni del terminale) non si scrive mai direttamente: sempre una copia', async () => {
  const p = prepara({ sessioniApp: () => null, accesa: () => false });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 't1', testo: 'Dal telefono', sessione: SESSIONE_A });
    assert.equal(p.sdk.registro.query.at(-1).forkSession, true);
    await p.aspetta((v) => v.tipo === 'fine');
  } finally { p.fine(); }
});

test('«Continua sul Mac»: la copia si apre nell’app Claude, prende il posto dell’originale e non si scrive più direttamente', async () => {
  const app = [{ id: SESSIONE_A, titolo: 'Fissata A', cwd: process.cwd(), ultimo: Date.now() - 180000, fissata: true, remota: true, laterale: false }];
  const p = prepara({ sessioniApp: () => app });
  try {
    // senza niente scritto dal telefono non c'è niente da passare: è già sul Mac
    await p.agente.gestisci({ tipo: 'passa', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'passata', sessione: SESSIONE_A, ok: false, motivo: 'gia_sul_mac' });
    await p.agente.gestisci({ tipo: 'passa', sessione: '0c0c0c0c-1111-4222-8333-444444444444' });
    assert.equal(p.mandati.at(-1).motivo, 'sessione_sconosciuta');
    // il telefono scrive: nasce la copia; mentre Claude lavora non si passa
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm1', testo: 'Dal telefono', sessione: SESSIONE_A });
    const copia = p.sdk.registro.query.at(-1).sessionId;
    await p.agente.gestisci({ tipo: 'passa', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'passata', sessione: SESSIONE_A, ok: false, motivo: 'al_lavoro' });
    await p.aspetta((v) => v.tipo === 'fine');
    assert.deepEqual(p.aperte, [], 'finora non si è aperto niente');
    // ora sì: la sessione qui si spegne, prende il nome dell'originale e si apre nell'app Claude
    await p.agente.gestisci({ tipo: 'passa', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'passata', sessione: SESSIONE_A, ok: true, a: copia });
    assert.deepEqual(p.aperte, [copia]);
    assert.equal(p.agente.vive.size, 0, 'una sola parte alla volta tiene accesa la sessione');
    assert.deepEqual(p.sdk.registro.rinominate, [[copia, 'Fissata A']]);
    assert.equal(p.agente.copie.has(SESSIONE_A), false);
    // l'app Claude ora ha anche la copia (senza titolo suo): nell'elenco prende il posto dell'originale
    app.push({ id: copia, titolo: '', cwd: process.cwd(), ultimo: Date.now(), fissata: false, remota: false, laterale: false });
    await p.agente.gestisci({ tipo: 'elenco' });
    assert.deepEqual(p.mandati.at(-1).sessioni.map((s) => [s.id, s.titolo, s.telefono]), [[copia, 'Fissata A', true]]);
    // passarla due volte non ha senso
    await p.agente.gestisci({ tipo: 'passa', sessione: copia });
    assert.equal(p.mandati.at(-1).motivo, 'gia_sul_mac');
    // dal telefono non ci si scrive più direttamente: è dell'app Claude, quindi si continua una copia nuova
    await p.agente.gestisci({ tipo: 'messaggio', id: 'm2', testo: 'Di nuovo dal telefono', sessione: copia });
    const o = p.sdk.registro.query.at(-1);
    assert.equal(o.resume, copia); assert.equal(o.forkSession, true); assert.notEqual(o.sessionId, copia);
    await p.aspetta((v) => v.tipo === 'fine' && v.sessione === copia);
    // se sul Mac si usa di nuovo la sessione vecchia, torna nell'elenco
    app[0].ultimo = Date.now() + 60000;
    await p.agente.gestisci({ tipo: 'elenco' });
    assert.deepEqual(p.mandati.at(-1).sessioni.map((s) => s.id).sort(), [SESSIONE_A, copia].sort());
    // dopo un riavvio del programma le sessioni passate restano dell'app Claude
    const dopo = creaAgente({ sdk: p.sdk, manda: () => {}, fileTelefono: path.join(p.temp, 'telefono.json'), sessioniApp: () => [], apriNellApp: async () => true });
    assert.equal(dopo.passate.get(copia).da, SESSIONE_A);
    dopo.ferma();
  } finally { p.fine(); }
});

test('«Continua sul Mac»: una sessione nata dal telefono passa con il suo id; senza app Claude o se non si apre, niente cambia', async () => {
  let apre = false;
  const aperte = [];
  const p = prepara({ sessioniApp: () => [], apriNellApp: async (id) => { aperte.push(id); return apre; } });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'n1', testo: 'Sessione nuova', cartella: process.cwd() });
    const nuova = p.mandati.at(-1).sessione;
    await p.aspetta((v) => v.tipo === 'fine');
    // l'app Claude non si apre: non si registra niente e si può continuare a scriverci
    await p.agente.gestisci({ tipo: 'passa', sessione: nuova });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'passata', sessione: nuova, ok: false, motivo: 'app_non_aperta' });
    assert.equal(p.agente.passate.size, 0);
    await p.agente.gestisci({ tipo: 'messaggio', id: 'n2', testo: 'Ancora qui', sessione: nuova });
    assert.equal(p.sdk.registro.query.at(-1).resume, nuova); assert.equal(p.sdk.registro.query.at(-1).forkSession, undefined);
    await p.aspetta((v) => v.tipo === 'fine' && p.eventi.filter((e) => e.tipo === 'fine').length === 2);
    // ora si apre: stesso id, e resta nell'elenco come sessione del telefono
    apre = true;
    await p.agente.gestisci({ tipo: 'passa', sessione: nuova });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'passata', sessione: nuova, ok: true, a: nuova });
    assert.deepEqual(aperte, [nuova, nuova]);
    assert.equal(p.sdk.registro.rinominate.length, 0, 'il nome non si tocca se non serve');
    await p.agente.gestisci({ tipo: 'elenco' });
    assert.deepEqual(p.mandati.at(-1).sessioni.map((s) => [s.id, s.telefono]), [[nuova, true]]);
    await p.agente.gestisci({ tipo: 'messaggio', id: 'n3', testo: 'Dopo il passaggio', sessione: nuova });
    assert.equal(p.sdk.registro.query.at(-1).forkSession, true, 'ora è dell’app Claude: si continua una copia');
    await p.aspetta((v) => v.tipo === 'fine' && p.eventi.filter((e) => e.tipo === 'fine').length === 3);
  } finally { p.fine(); }
  // senza l'app Claude sul Mac non c'è dove passarla
  const q = prepara({ sessioniApp: () => null });
  try {
    await q.agente.gestisci({ tipo: 'passa', sessione: SESSIONE_A });
    assert.deepEqual(q.mandati.at(-1), { tipo: 'passata', sessione: SESSIONE_A, ok: false, motivo: 'app_claude_assente' });
  } finally { q.fine(); }
});

test('una sessione nuova parte nella cartella scelta, solo se è ammessa', async () => {
  const p = prepara();
  try {
    const cartella = path.join(os.homedir(), 'Documents');
    await p.agente.gestisci({ tipo: 'messaggio', id: 'n1', testo: 'Ciao', cartella });
    const r = p.mandati.at(-1);
    assert.equal(r.tipo, 'ricevuto'); assert.match(r.sessione, ID); assert.equal(r.da, undefined);
    assert.equal(p.sdk.registro.query.at(-1).sessionId, r.sessione); assert.equal(p.sdk.registro.query.at(-1).resume, undefined);
    await p.aspetta((v) => v.tipo === 'fine' && v.sessione === r.sessione);
    await p.agente.gestisci({ tipo: 'elenco' });
    const nuova = p.mandati.at(-1).sessioni.find((s) => s.id === r.sessione);
    assert.equal(nuova?.telefono, true, 'una sessione nata dal telefono compare nell’elenco');
    await p.agente.gestisci({ tipo: 'messaggio', id: 'n2', testo: 'Ciao', cartella: '/etc' });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'rifiutato', id: 'n2', motivo: 'cartella_non_ammessa' });
    const nascosta = mkdtempSync(path.join(os.homedir(), '.claudevoce-prova-'));
    try {
      mkdirSync(path.join(nascosta, 'dentro'));
      await p.agente.gestisci({ tipo: 'messaggio', id: 'n3', testo: 'Ciao', cartella: path.join(nascosta, 'dentro') });
      assert.equal(p.mandati.at(-1).motivo, 'cartella_non_ammessa', 'niente cartelle nascoste');
    } finally { rmSync(nascosta, { recursive: true, force: true }); }
    await p.agente.gestisci({ tipo: 'messaggio', id: 'n4', testo: 'Ciao', sessione: '0d0d0d0d-1111-4222-8333-444444444444' });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'rifiutato', id: 'n4', motivo: 'sessione_sconosciuta' });
  } finally { p.fine(); }
});

test('i permessi li decide l’utente dal telefono: Sì passa, No ferma, un id vecchio no', async () => {
  const p = prepara();
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'p1', testo: 'Chiedimi un permesso', sessione: SESSIONE_A });
    const sessione = SESSIONE_A;
    const richiesta = await p.aspetta((v) => v.tipo === 'permesso');
    assert.equal(richiesta.sessione, sessione); assert.equal(richiesta.strumento, 'Bash');
    assert.match(richiesta.descrizione, /Elenca i file/); assert.match(richiesta.anteprima, /ls -la/);
    await p.agente.gestisci({ tipo: 'elenco' });
    assert.equal(p.mandati.at(-1).sessioni.find((s) => s.id === sessione).attesa, true, 'nell’elenco: in attesa dell’utente');
    await p.agente.gestisci({ tipo: 'permesso', id: richiesta.permesso.toUpperCase(), scelta: 'si' });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'esito-permesso', id: richiesta.permesso, ok: true });
    assert.equal((await p.aspetta((v) => v.tipo === 'permesso-chiuso')).scelta, 'si');
    assert.match((await p.aspetta((v) => v.tipo === 'risposta' && /Permesso/.test(v.testo))).testo, /Permesso ricevuto/);
    await p.agente.gestisci({ tipo: 'permesso', id: richiesta.permesso, scelta: 'no' });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'esito-permesso', id: richiesta.permesso, ok: false, motivo: 'nessuna richiesta aperta con questo id' });
    p.eventi.length = 0;
    await p.agente.gestisci({ tipo: 'messaggio', id: 'p2', testo: 'Un altro permesso', sessione });
    const seconda = await p.aspetta((v) => v.tipo === 'permesso');
    await p.agente.gestisci({ tipo: 'permesso', id: seconda.permesso, scelta: 'no' });
    assert.match((await p.aspetta((v) => v.tipo === 'risposta')).testo, /Permesso negato/);
  } finally { p.fine(); }
});

test('limiti: testi troppo lunghi e troppi messaggi al minuto', async () => {
  const p = prepara();
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'l1', testo: 'x'.repeat(LIMITI.testoIn + 1), sessione: SESSIONE_A });
    assert.equal(p.mandati.at(-1).motivo, 'testo_non_valido');
    for (let i = 0; i < LIMITI.messaggiAlMinuto; i++) await p.agente.gestisci({ tipo: 'messaggio', id: 'r' + i, testo: 'x', sessione: SESSIONE_A });
    await p.agente.gestisci({ tipo: 'messaggio', id: 'oltre', testo: 'x', sessione: SESSIONE_A });
    assert.deepEqual(p.mandati.at(-1), { tipo: 'rifiutato', id: 'oltre', motivo: 'troppi_messaggi' });
  } finally { p.fine(); }
});

test('interrompi ferma il lavoro della sessione viva', async () => {
  const p = prepara();
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'i1', testo: 'Lavora', sessione: SESSIONE_A });
    await p.agente.gestisci({ tipo: 'interrompi', sessione: SESSIONE_A });
    assert.equal(p.sdk.registro.interrotte, 1);
  } finally { p.fine(); }
});

test('il collegamento al Worker si riprende dopo una caduta, anche senza sessioni accese; se un altro Mac prende il posto si ferma', async () => {
  const { WebSocketServer } = await import('ws');
  const { spawn } = await import('node:child_process');
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((ok) => server.on('listening', ok));
  const url = `ws://127.0.0.1:${server.address().port}/api/mac`;
  let arrivi = 0, chiudi = 'cadi';
  server.on('connection', (ws) => {
    arrivi++;
    ws.once('message', () => {
      if (chiudi === 'cadi') ws.terminate();                 // come una caduta della linea (1006)
      else if (chiudi === 'sostituito') ws.close(1000, 'sostituito');
    });
  });
  try {
    // Un programma vero in un processo a parte: dopo la caduta deve restare acceso e ricollegarsi
    const figlio = spawn(process.execPath, ['--input-type=module', '-e', `
      import { creaAgente, creaPonte } from ${JSON.stringify(new URL('./agente.mjs', import.meta.url).href)};
      const agente = creaAgente({ sdk: { listSessions: async () => [] }, manda: (v) => ponte.manda(v), sessioniApp: () => [] });
      const ponte = creaPonte({ url: ${JSON.stringify(url)}, tokenMac: 'x', agente, nome: 'prova', log: (r) => console.log(r) });
      ponte.avvia();`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let uscito = false; figlio.on('exit', () => { uscito = true; });
    for (let i = 0; i < 60 && arrivi < 3; i++) await attendi(100);
    assert.ok(arrivi >= 3, 'deve ricollegarsi dopo ogni caduta');
    assert.equal(uscito, false, 'senza sessioni accese il programma non deve chiudersi');
    // Ora un altro Mac prende il posto: si ferma e non riprova più
    chiudi = 'sostituito';
    const prima = arrivi;
    for (let i = 0; i < 60 && !uscito; i++) await attendi(100);
    assert.equal(uscito, true, 'sostituito: il programma si ferma');
    assert.ok(arrivi <= prima + 1, 'e non fa a gara per il posto');
    figlio.kill();
  } finally { server.close(); }
});

test('avviso d’errore chiaro: accesso scaduto, limiti, mai «errore (success)»', () => {
  const scaduto = testoErrore({ subtype: 'success', is_error: true, result: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run claude auth login to sign in again' });
  assert.match(scaduto, /accesso di Claude Code/);
  assert.match(scaduto, /claude auth login/);
  assert.match(testoErrore({ subtype: 'error_max_turns' }), /troppi passaggi/);
  assert.match(testoErrore({ is_error: true, result: 'API Error: 429 rate limit' }), /limite di utilizzo/);
  assert.equal(testoErrore({ subtype: 'success', is_error: true }), 'Claude Code si è fermato con un errore.');
  assert.doesNotMatch(scaduto + testoErrore({ subtype: 'success' }), /success/);
});

test('accesso di lunga durata: letto da private/claude-oauth-token, solo se valido, senza toccare una variabile già messa', () => {
  const radice = mkdtempSync(path.join(os.tmpdir(), 'cv-accesso-'));
  try {
    const env = {};
    assert.equal(accessoLungo(radice, env), 'normale');
    mkdirSync(path.join(radice, 'private'));
    writeFileSync(path.join(radice, 'private', 'claude-oauth-token'), 'qualcosa di sbagliato\n');
    assert.equal(accessoLungo(radice, env), 'non_valido');
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    const finto = 'sk-ant-oat01-' + 'x'.repeat(40);
    writeFileSync(path.join(radice, 'private', 'claude-oauth-token'), finto + '\n');
    assert.equal(accessoLungo(radice, env), 'lunga_durata');
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, finto);
    assert.equal(accessoLungo(radice, { CLAUDE_CODE_OAUTH_TOKEN: 'già' }), 'ambiente');
  } finally { rmSync(radice, { recursive: true, force: true }); }
});

test('elenco: delle attività programmate resta solo l’esecuzione più recente; fissate e sessioni in uso restano sempre', () => {
  const s = (id, programmata, ultimo, extra = {}) => ({ id, programmata, ultimo, fissata: false, ...extra });
  const sessioni = [
    s('a1', 'vinted', 1), s('a2', 'vinted', 3), s('a3', 'vinted', 2),
    s('b1', 'ssd', 5), s('b2', 'ssd', 4, { fissata: true }), s('b3', 'ssd', 1),
    s('c', '', 0), s('d', '', 9),
  ];
  const nascoste = ripetizioniNascoste(sessioni, new Set(['b3']));
  assert.deepEqual([...nascoste].sort(), ['a1', 'a3']);
  assert.ok(!nascoste.has('a2') && !nascoste.has('b1') && !nascoste.has('b2') && !nascoste.has('c') && !nascoste.has('d'));
});

test('passaggio automatico: finita la risposta, una chat nata dal telefono si apre da sola nell’app Claude, in sottofondo', async () => {
  const vecchio = LIMITI.passaggioMs; LIMITI.passaggioMs = 60;
  const aperte = [];
  const p = prepara({ sessioniApp: () => [], apriNellApp: async (id, o) => { aperte.push([id, o?.sfondo]); return true; } });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'a1', testo: 'Sessione nuova', cartella: process.cwd() });
    const nuova = p.mandati.at(-1).sessione;
    await p.aspetta((v) => v.tipo === 'fine');
    const esito = await p.aspetta((v) => v.tipo === 'passata');
    assert.deepEqual(esito, { tipo: 'passata', sessione: nuova, ok: true, a: nuova });
    assert.deepEqual(aperte, [[nuova, true]], 'una volta sola, senza portare davanti l’app Claude');
    assert.equal(p.agente.passate.has(nuova), true);
    // già sul Mac: la risposta dopo non la riapre
    await p.agente.gestisci({ tipo: 'messaggio', id: 'a2', testo: 'Ancora', sessione: nuova });
    await p.aspetta((v) => v.tipo === 'fine' && p.eventi.filter((e) => e.tipo === 'fine').length === 2);
    await attendi(150);
    assert.equal(aperte.length, 1);
  } finally { LIMITI.passaggioMs = vecchio; p.fine(); }
});

test('passaggio automatico: se il telefono riscrive subito si aspetta; una chat dell’app Claude non si passa mai', async () => {
  const vecchio = LIMITI.passaggioMs; LIMITI.passaggioMs = 120;
  const aperte = [];
  const p = prepara({ sessioniApp: () => [], apriNellApp: async (id) => { aperte.push(id); return true; } });
  try {
    await p.agente.gestisci({ tipo: 'messaggio', id: 'b1', testo: 'Sessione nuova', cartella: process.cwd() });
    const nuova = p.mandati.at(-1).sessione;
    await p.aspetta((v) => v.tipo === 'fine');
    await p.agente.gestisci({ tipo: 'messaggio', id: 'b2', testo: 'Subito dopo', sessione: nuova });
    await p.aspetta((v) => v.tipo === 'fine' && p.eventi.filter((e) => e.tipo === 'fine').length === 2);
    await attendi(60);
    assert.equal(aperte.length, 0, 'il primo giro è superato dal secondo messaggio');
    await p.aspetta((v) => v.tipo === 'passata');
    assert.deepEqual(aperte, [nuova]);
  } finally { LIMITI.passaggioMs = vecchio; p.fine(); }
  const q = prepara({ accesa: () => false, apriNellApp: async (id) => { aperte.push(id); return true; } });
  LIMITI.passaggioMs = 40;
  try {
    aperte.length = 0;
    await q.agente.gestisci({ tipo: 'messaggio', id: 'c1', testo: 'Nella fissata', sessione: SESSIONE_A });
    await q.aspetta((v) => v.tipo === 'fine');
    await attendi(150);
    assert.equal(aperte.length, 0, 'scritta direttamente: è già la chat del Mac');
  } finally { LIMITI.passaggioMs = vecchio; q.fine(); }
});
