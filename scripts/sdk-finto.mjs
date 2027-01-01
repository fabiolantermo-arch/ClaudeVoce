// Un Agent SDK finto, per provare il programma del Mac e l'app senza Claude vero (non spende niente, non esegue niente).
// Ha le stesse funzioni usate da mac/agente.mjs: listSessions, getSessionInfo, getSessionMessages, renameSession, query.
// Risponde con un'eco; a un messaggio con la parola «permesso» chiede un permesso finto (Bash: ls -la).
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const radice = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SESSIONE_A = '0a0a0a0a-1111-4222-8333-444444444444';
export const SESSIONE_B = '0b0b0b0b-1111-4222-8333-444444444444';
// Al posto dell'apertura vera dell'app Claude («Continua sul Mac»): nelle prove si annota soltanto quale sessione si
// sarebbe aperta. Nessuna prova apre davvero l'app Claude.
export const aperteFinte = [];
export const apriFinta = async (id) => { aperteFinte.push(id); return true; };

// L'app Claude finta tiene accesa la sessione A (il telefono ne fa una copia) e spenta la B (ci si scrive direttamente).
// Nessuna prova guarda i processi veri del Mac.
export const accesaFinta = (sessione) => sessione.id !== SESSIONE_B;
// La pausa finta non riesce mai: nessuna prova manda segnali ai processi del Mac.
export const pausaFinta = async () => false;

// Come le sessioni dell'app Claude: tutte e due fissate e col Controllo remoto.
export const sessioniAppFinte = () => [
  { id: SESSIONE_A, titolo: 'Prova del progetto ClaudeVoce', cwd: radice, ultimo: Date.now() - 3 * 60000, fissata: true, remota: true, laterale: false },
  { id: SESSIONE_B, titolo: 'Sessione nella cartella Documenti', cwd: path.join(os.homedir(), 'Documents'), ultimo: Date.now() - 26 * 3600000, fissata: true, remota: true, laterale: false },
];
const utente = (testo) => ({ type: 'user', message: { role: 'user', content: testo }, parent_tool_use_id: null });
const claude = (blocchi) => ({ type: 'assistant', message: { role: 'assistant', content: blocchi }, parent_tool_use_id: null });

export function sdkFinto({ adesso = () => Date.now() } = {}) {
  const t = adesso();
  const sessioni = new Map([
    [SESSIONE_A, { sessionId: SESSIONE_A, summary: 'Prova del progetto ClaudeVoce', cwd: radice, lastModified: t - 3 * 60000 }],
    [SESSIONE_B, { sessionId: SESSIONE_B, summary: 'Sessione nella cartella Documenti', cwd: path.join(os.homedir(), 'Documents'), lastModified: t - 26 * 3600000 }],
  ]);
  const messaggi = new Map([
    [SESSIONE_A, [
      utente('Quanti test ci sono nel progetto?'),
      claude([{ type: 'text', text: 'Controllo subito.' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Lancia i test' } }]),
      utente([{ type: 'tool_result', tool_use_id: 'x', content: '20 passed' }]),
      claude([{ type: 'text', text: 'Ci sono 20 test e passano tutti.' }]),
    ]],
    [SESSIONE_B, [utente('<command-name>/init</command-name>'), claude([{ type: 'text', text: 'Ho creato CLAUDE.md.' }])]],
  ]);
  const registro = { query: [], interrotte: 0, rinominate: [], modi: [], modelli: [], impostazioni: [] };
  return {
    registro, sessioni, messaggi,
    async listSessions() { return [...sessioni.values()].sort((a, b) => b.lastModified - a.lastModified); },
    async getSessionInfo(id) { return sessioni.get(id); },
    async getSessionMessages(id) { return messaggi.get(id) ?? []; },
    async renameSession(id, titolo) { if (!sessioni.has(id)) throw new Error('not found'); sessioni.get(id).customTitle = titolo; registro.rinominate.push([id, titolo]); },
    query({ prompt, options }) {
      registro.query.push(options);
      const id = options.sessionId ?? options.resume;
      if (!messaggi.has(id)) messaggi.set(id, options.resume && options.forkSession ? [...(messaggi.get(options.resume) ?? [])] : []);
      const vecchia = options.resume ? sessioni.get(options.resume) : undefined;
      const generatore = (async function* () {
        for await (const u of prompt) {
          const testo = typeof u.message.content === 'string' ? u.message.content : '';
          messaggi.get(id).push(utente(testo));
          if (!sessioni.has(id)) sessioni.set(id, { sessionId: id, summary: vecchia?.summary ?? testo, cwd: options.cwd, lastModified: adesso() });
          sessioni.get(id).lastModified = adesso();
          let risposta;
          if (/\blento\b/i.test(testo)) await new Promise((ok) => setTimeout(ok, 8000));   // per vedere «sta lavorando»
          if (/\btest\b/i.test(testo)) yield claude([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Lancia i test' } }]);
          if (/sottofondo/i.test(testo)) {
            // Come una revisione: un agente parte in sottofondo, la risposta finisce, lui continua (e chiede un permesso),
            // poi Claude riparte da solo per dire com'è andata.
            yield { type: 'system', subtype: 'task_started', task_id: 'compito1', task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Revisione finta', is_backgrounded: true };
            yield claude([{ type: 'text', text: 'Ho avviato la revisione in sottofondo.' }]);
            yield { type: 'result', subtype: 'success', is_error: false, session_id: id };
            await new Promise((ok) => setTimeout(ok, 150));
            yield { type: 'system', subtype: 'task_progress', task_id: 'compito1', description: 'Revisione finta', last_tool_name: 'Read', usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 } };
            await options.canUseTool('Bash', { command: 'git diff' }, { signal: options.abortController.signal, title: 'Guarda le modifiche (finto)', displayName: 'Bash' });
            yield { type: 'system', subtype: 'task_notification', task_id: 'compito1', status: 'completed', output_file: '', summary: 'fatto' };
            await new Promise((ok) => setTimeout(ok, 60));
            const fine = claude([{ type: 'text', text: 'Revisione finita: nessun problema.' }]);
            messaggi.get(id).push(fine);
            yield fine;
            yield { type: 'result', subtype: 'success', is_error: false, session_id: id };
            continue;
          }
          if (/permesso/i.test(testo)) {
            const r = await options.canUseTool('Bash', { command: 'ls -la' }, { signal: options.abortController.signal, title: 'Elenca i file della cartella (finto, non viene eseguito)', displayName: 'Bash' });
            risposta = r.behavior === 'allow' ? 'Permesso ricevuto: avrei eseguito il comando (è una prova, non ho fatto niente).' : 'Permesso negato: non faccio niente.';
          } else risposta = `Ho ricevuto: «${testo}». (Questo è il Claude finto di prova.)`;
          const m = claude([{ type: 'text', text: risposta }]);
          messaggi.get(id).push(m);
          yield m;
          yield { type: 'result', subtype: 'success', is_error: false, session_id: id };
        }
      })();
      generatore.interrupt = async () => { registro.interrotte++; };
      generatore.setPermissionMode = async (modo) => { if (modo === 'auto' && options.cwd.includes('senza-auto')) throw new Error('auto mode not available'); registro.modi.push([id, modo]); };
      generatore.setModel = async (modello) => { registro.modelli.push([id, modello]); };
      generatore.applyFlagSettings = async (impostazioni) => { registro.impostazioni.push([id, impostazioni]); };
      return generatore;
    },
  };
}
