import { afterEach, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import worker from '../src/index';
import { dallApp, dalMac, voce, LIMITI } from '../src/protocollo';

const MAC = 'm'.repeat(64), APP = 'a'.repeat(64);
const S = '11111111-2222-4333-8444-555555555555', S2 = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const config = { ...env, MAC_TOKEN: MAC, APP_TOKEN: APP } as any;
const prese: WebSocket[] = [];
afterEach(() => { for (const ws of prese.splice(0)) if (ws.readyState === 1) ws.close(); });

class Posta {
  valori: any[] = []; attese: { prova: (v: any) => boolean; ok: (v: any) => void }[] = []; chiusura?: { code: number; reason: string };
  constructor(readonly ws: WebSocket) {
    ws.addEventListener('message', (e) => {
      const v = JSON.parse(e.data as string), i = this.attese.findIndex((a) => a.prova(v));
      if (i >= 0) this.attese.splice(i, 1)[0].ok(v); else this.valori.push(v);
    });
    ws.addEventListener('close', (e) => { this.chiusura = { code: e.code, reason: e.reason }; });
  }
  prossimo(prova: (v: any) => boolean): Promise<any> {
    const i = this.valori.findIndex(prova); if (i >= 0) return Promise.resolve(this.valori.splice(i, 1)[0]);
    return new Promise((ok, no) => { const t = setTimeout(() => no(Error('nessun messaggio')), 1000); this.attese.push({ prova, ok: (v) => { clearTimeout(t); ok(v); } }); });
  }
  manda(v: unknown) { this.ws.send(typeof v === 'string' ? v : JSON.stringify(v)); }
  async chiusa() { for (let i = 0; i < 50 && !this.chiusura; i++) await new Promise((r) => setTimeout(r, 10)); return this.chiusura; }
}
const richiesta = (percorso: string, token?: string, ws = true) => new Request('https://claudevoce.test' + percorso, { headers: { ...(ws ? { upgrade: 'websocket' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) } });
async function apri(ruolo: 'mac' | 'app') {
  const r = await worker.fetch(richiesta('/api/' + ruolo, ruolo === 'mac' ? MAC : APP), config);
  expect(r.status).toBe(101);
  const ws = r.webSocket!; prese.push(ws); const posta = new Posta(ws); ws.accept();
  return { posta, primo: await posta.prossimo((v) => v.tipo === 'collegato') };
}

it('risponde alla pagina iniziale e rifiuta i percorsi sconosciuti', async () => {
  expect(await (await worker.fetch(richiesta('/', undefined, false), config)).text()).toBe('ClaudeVoce\n');
  expect((await worker.fetch(richiesta('/altro', APP), config)).status).toBe(404);
});

it('ogni ruolo vuole il suo token: niente token, token sbagliato o scambiato è 401', async () => {
  expect((await worker.fetch(richiesta('/api/app'), config)).status).toBe(401);
  expect((await worker.fetch(richiesta('/api/app', MAC), config)).status).toBe(401);
  expect((await worker.fetch(richiesta('/api/mac', APP), config)).status).toBe(401);
  expect((await worker.fetch(richiesta('/api/stato', MAC, false), config)).status).toBe(401);
  expect((await worker.fetch(richiesta('/api/app', APP), { ...config, APP_TOKEN: 'corto' })).status).toBe(401);
  expect((await worker.fetch(richiesta('/api/app', APP, false), config)).status).toBe(426);
});

it('un messaggio dell’app arriva al Mac ed è «consegnato» solo con la conferma del Mac', async () => {
  const mac = await apri('mac');
  expect(mac.primo).toEqual({ tipo: 'collegato', ruolo: 'mac', app: false });
  mac.posta.manda({ tipo: 'ciao', cartella: 'robottino' });
  const app = await apri('app');
  expect(app.primo.mac).toEqual({ collegato: true, cartella: 'robottino' });
  await mac.posta.prossimo((v) => v.tipo === 'app' && v.collegata === true);
  app.posta.manda({ tipo: 'messaggio', id: 'm1', testo: '  Ciao Claude  ', sessione: S });
  expect(await mac.posta.prossimo((v) => v.tipo === 'messaggio')).toEqual({ tipo: 'messaggio', id: 'm1', testo: 'Ciao Claude', sessione: S });
  expect(app.posta.valori.some((v) => v.tipo === 'consegnato')).toBe(false);
  mac.posta.manda({ tipo: 'ricevuto', id: 'm1', sessione: S });
  expect(await app.posta.prossimo((v) => v.tipo === 'consegnato')).toEqual({ tipo: 'consegnato', id: 'm1', sessione: S });
  const stato = await (await worker.fetch(richiesta('/api/stato', APP, false), config)).json();
  expect(stato).toEqual({ mac: { collegato: true, cartella: 'robottino' }, app: true, voce: false, ultimaChiamata: null, chiamate: [] });
});

it('senza Mac il messaggio è «non consegnato», mai finto', async () => {
  const app = await apri('app');
  expect(app.primo.mac).toEqual({ collegato: false });
  app.posta.manda({ tipo: 'messaggio', id: 'x1', testo: 'ci sei?', sessione: S });
  expect(await app.posta.prossimo((v) => v.tipo === 'non-consegnato')).toEqual({ tipo: 'non-consegnato', id: 'x1', motivo: 'mac_scollegato' });
  app.posta.manda({ tipo: 'permesso', id: 'abcde', scelta: 'si' });
  expect(await app.posta.prossimo((v) => v.tipo === 'esito-permesso')).toMatchObject({ id: 'abcde', ok: false, motivo: 'mac_scollegato' });
});

it('un messaggio senza conferma entro il tempo diventa «non consegnato»; anche se il Mac si scollega', async () => {
  const mac = await apri('mac'), app = await apri('app');
  app.posta.manda({ tipo: 'messaggio', id: 'lento', testo: 'uno', sessione: S });
  await mac.posta.prossimo((v) => v.tipo === 'messaggio');
  const stub = config.PONTE.getByName('principale');
  await runInDurableObject(stub, async (_o: any, stato: DurableObjectState) => {
    for (const ws of stato.getWebSockets('app')) { const s = ws.deserializeAttachment(); s.inAttesa = s.inAttesa.map((a: any) => ({ ...a, fino: 0 })); ws.serializeAttachment(s); }
  });
  await runDurableObjectAlarm(stub);
  expect(await app.posta.prossimo((v) => v.tipo === 'non-consegnato')).toEqual({ tipo: 'non-consegnato', id: 'lento', motivo: 'nessuna_conferma' });
  app.posta.manda({ tipo: 'messaggio', id: 'due', testo: 'due', sessione: S });
  await mac.posta.prossimo((v) => v.id === 'due');
  mac.posta.ws.close();
  expect(await app.posta.prossimo((v) => v.tipo === 'non-consegnato')).toEqual({ tipo: 'non-consegnato', id: 'due', motivo: 'mac_scollegato' });
  expect(await app.posta.prossimo((v) => v.tipo === 'mac')).toEqual({ tipo: 'mac', collegato: false });
});

it('gli eventi del Mac arrivano all’app, sono salvati e si riprendono dopo una ricollegata', async () => {
  const mac = await apri('mac'), app = await apri('app');
  mac.posta.manda({ tipo: 'evento', id: 1, voce: { tipo: 'aggiornamento', testo: 'Leggo i file' } });
  expect(await mac.posta.prossimo((v) => v.tipo === 'salvato')).toEqual({ tipo: 'salvato', id: 1 });
  const primo = await app.posta.prossimo((v) => v.tipo === 'evento');
  expect(primo.voce).toMatchObject({ tipo: 'aggiornamento', testo: 'Leggo i file' });
  mac.posta.manda({ tipo: 'evento', id: 2, voce: { tipo: 'risposta', testo: 'Fatto.', sessione: S, ora: '2026-11-17T20:00:00.000Z' } });
  const secondo = await app.posta.prossimo((v) => v.tipo === 'evento');
  expect(secondo.seq).toBe(primo.seq + 1);
  app.posta.ws.close();
  const dopo = await apri('app');
  dopo.posta.manda({ tipo: 'riprendi', dopo: primo.seq });
  const ripreso = await dopo.posta.prossimo((v) => v.tipo === 'evento');
  expect(ripreso).toEqual({ tipo: 'evento', seq: secondo.seq, voce: { tipo: 'risposta', testo: 'Fatto.', sessione: S, ora: '2026-11-17T20:00:00.000Z' } });
  expect(await dopo.posta.prossimo((v) => v.tipo === 'ripreso')).toEqual({ tipo: 'ripreso', ultimo: secondo.seq });
});

it('il permesso va dall’app al Mac e l’esito torna all’app', async () => {
  const mac = await apri('mac'), app = await apri('app');
  mac.posta.manda({ tipo: 'evento', id: 1, voce: { tipo: 'permesso', permesso: 'nkkoy', strumento: 'Write', descrizione: 'Scrive un file', anteprima: '{}' } });
  expect((await app.posta.prossimo((v) => v.tipo === 'evento')).voce).toMatchObject({ permesso: 'nkkoy', strumento: 'Write' });
  app.posta.manda({ tipo: 'permesso', id: 'NKKOY', scelta: 'no' });
  expect(await mac.posta.prossimo((v) => v.tipo === 'permesso')).toEqual({ tipo: 'permesso', id: 'nkkoy', scelta: 'no' });
  mac.posta.manda({ tipo: 'esito-permesso', id: 'nkkoy', ok: true });
  expect(await app.posta.prossimo((v) => v.tipo === 'esito-permesso')).toEqual({ tipo: 'esito-permesso', id: 'nkkoy', ok: true });
});

it('un collegamento nuovo dello stesso ruolo sostituisce il vecchio', async () => {
  const prima = await apri('app'), seconda = await apri('app');
  expect((await prima.posta.chiusa())?.reason).toBe('sostituito');
  expect(seconda.posta.ws.readyState).toBe(1);
});

it('messaggi non validi chiudono il collegamento, e chi la sa lunga non passa', async () => {
  const app = await apri('app');
  app.posta.manda({ tipo: 'messaggio', id: 'ok', testo: 'x'.repeat(LIMITI.testoIn + 1), sessione: S });
  expect((await app.posta.chiusa())?.reason).toBe('comando_non_valido');
  const mac = await apri('mac');
  mac.posta.manda({ tipo: 'evento', id: 1, voce: { tipo: 'comando', testo: 'rm -rf' } });
  expect((await mac.posta.chiusa())?.reason).toBe('evento_non_valido');
  const altro = await apri('app');
  altro.posta.manda('{rotto');
  expect((await altro.posta.chiusa())?.reason).toBe('json_non_valido');
});

it('il protocollo ricostruisce solo i campi noti', () => {
  expect(dallApp({ tipo: 'messaggio', id: 'a b', testo: 'x' })).toBeNull();
  expect(dallApp({ tipo: 'permesso', id: 'abcdl', scelta: 'si' })).toBeNull();
  expect(dallApp({ tipo: 'riprendi', dopo: -1 })).toBeNull();
  expect(dalMac({ tipo: 'ciao', cartella: 'x'.repeat(500), extra: 1 })).toEqual({ tipo: 'ciao', cartella: 'x'.repeat(120) });
  expect(voce({ tipo: 'risposta', testo: '   ' })).toBeNull();
  expect(voce({ tipo: 'permesso', permesso: 'abcde', strumento: 'Bash', descrizione: 'd'.repeat(9000), segreto: 'no' })).toMatchObject({ descrizione: 'd'.repeat(LIMITI.campo) });
  expect(voce({ tipo: 'permesso', permesso: 'abcde', strumento: 'Bash' })).not.toHaveProperty('segreto');
  // Un messaggio va o in una sessione esistente o in una cartella nuova: mai tutte e due, mai nessuna
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x' })).toBeNull();
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', sessione: S, cartella: '/Users/x' })).toBeNull();
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', sessione: 'non-un-uuid' })).toBeNull();
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: '/Users/x/../../etc' })).toBeNull();
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: 'relativa' })).toBeNull();
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: '/Users/x/Progetto' })).toEqual({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: '/Users/x/Progetto' });
  expect(dallApp({ tipo: 'cronologia', sessione: S, prima: -1 })).toBeNull();
  expect(dallApp({ tipo: 'guardo', sessione: null })).toEqual({ tipo: 'guardo', sessione: null });
  // Elenco e cronologia dal Mac: solo campi noti, limiti
  const info = { id: S, titolo: ' Robottino ', cartella: '/Users/x/robottino', ultimo: 5, attiva: true, telefono: false, lavora: false, attesa: true, segreto: 1 };
  expect(dalMac({ tipo: 'elenco', sessioni: [info] })).toEqual({ tipo: 'elenco', sessioni: [{ id: S, titolo: 'Robottino', cartella: '/Users/x/robottino', ultimo: 5, attiva: true, telefono: false, lavora: false, attesa: true, fissata: false, remota: false, laterale: false, alMac: false, modo: 'default', modello: '', impegno: '', daPassare: false }] });
  expect(dalMac({ tipo: 'elenco', sessioni: [{ ...info, id: 'x' }] })).toBeNull();
  expect(dalMac({ tipo: 'elenco', sessioni: Array(LIMITI.sessioni + 1).fill(info) })).toBeNull();
  expect(dalMac({ tipo: 'cronologia', sessione: S, voci: [{ ruolo: 'utente', testo: 'ciao' }], inizio: 0, totale: 1 })).toEqual({ tipo: 'cronologia', sessione: S, voci: [{ ruolo: 'utente', testo: 'ciao' }], inizio: 0, totale: 1 });
  expect(dalMac({ tipo: 'cronologia', sessione: S, voci: [{ ruolo: 'sistema', testo: 'x' }], inizio: 0, totale: 1 })).toBeNull();
  expect(dalMac({ tipo: 'cronologia', sessione: S, voci: [{ ruolo: 'utente', testo: 'x' }], inizio: 3, totale: 2 })).toBeNull();
  expect(dalMac({ tipo: 'ricevuto', id: 'a', sessione: S2, da: S })).toEqual({ tipo: 'ricevuto', id: 'a', sessione: S2, da: S });
  // «Continua sul Mac»
  expect(dallApp({ tipo: 'passa', sessione: S })).toEqual({ tipo: 'passa', sessione: S });
  expect(dallApp({ tipo: 'passa', sessione: 'x' })).toBeNull();
  // Modalità dei permessi e modello: solo le modalità ammesse, solo nomi di modello
  expect(dallApp({ tipo: 'imposta', sessione: S, modo: 'auto', altro: 1 })).toEqual({ tipo: 'imposta', sessione: S, modo: 'auto' });
  expect(dallApp({ tipo: 'imposta', sessione: S, modello: '' })).toEqual({ tipo: 'imposta', sessione: S, modello: '' });
  expect(dallApp({ tipo: 'imposta', sessione: S, impegno: 'high' })).toEqual({ tipo: 'imposta', sessione: S, impegno: 'high' });
  expect(dallApp({ tipo: 'imposta', sessione: S, impegno: '' })).toEqual({ tipo: 'imposta', sessione: S, impegno: '' });
  expect(dallApp({ tipo: 'imposta', sessione: S, impegno: 'massimo' })).toBeNull();
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: '/Users/x/P', impegno: 'low' })).toEqual({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: '/Users/x/P', impegno: 'low' });
  expect(dallApp({ tipo: 'imposta', sessione: S, modo: 'plan', modello: 'claude-opus-5-5' })).toEqual({ tipo: 'imposta', sessione: S, modo: 'plan', modello: 'claude-opus-5-5' });
  for (const no of [{ modo: 'tutto' }, { modo: 'dontAsk' }, { modello: 'gpt x' }, { modello: 5 }, {}]) expect(dallApp({ tipo: 'imposta', sessione: S, ...no })).toBeNull();
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: '/Users/x/P', modo: 'acceptEdits', modello: 'claude-haiku-5-5' })).toEqual({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: '/Users/x/P', modo: 'acceptEdits', modello: 'claude-haiku-5-5' });
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', sessione: S, modo: 'auto' })).toBeNull();
  expect(dallApp({ tipo: 'messaggio', id: 'a', testo: 'x', cartella: '/Users/x/P', modo: 'dontAsk' })).toBeNull();
  expect(dalMac({ tipo: 'impostata', sessione: S, modo: 'auto', modello: 'claude-opus-5-5', ok: true, altro: 1 })).toEqual({ tipo: 'impostata', sessione: S, modo: 'auto', modello: 'claude-opus-5-5', impegno: '', ok: true });
  expect(dalMac({ tipo: 'impostata', sessione: S, modo: 'dontAsk', modello: 7, ok: false, motivo: 'no' })).toEqual({ tipo: 'impostata', sessione: S, modo: 'default', modello: '', impegno: '', ok: false, motivo: 'no' });
  expect(dalMac({ tipo: 'elenco', sessioni: [{ ...{ id: S, titolo: 'R', cartella: '/Users/x/r', ultimo: 5 }, modo: 'auto', modello: 'claude-fable-5-2', daPassare: true }] })!).toMatchObject({ sessioni: [{ modo: 'auto', modello: 'claude-fable-5-2', daPassare: true }] });
  expect(dalMac({ tipo: 'passata', sessione: S, ok: true, a: S2, altro: 1 })).toEqual({ tipo: 'passata', sessione: S, ok: true, a: S2 });
  expect(dalMac({ tipo: 'passata', sessione: S, ok: false, motivo: 'al_lavoro', a: S2 })).toEqual({ tipo: 'passata', sessione: S, ok: false, motivo: 'al_lavoro' });
  expect(dalMac({ tipo: 'passata', sessione: S })).toBeNull();
  expect(voce({ tipo: 'fine', sessione: S })).toMatchObject({ tipo: 'fine', sessione: S });
});

it('elenco, cronologia e interruzione passano tra app e Mac; senza Mac l’app lo sa', async () => {
  const sola = await apri('app');
  sola.posta.manda({ tipo: 'elenco' });
  expect(await sola.posta.prossimo((v) => v.tipo === 'non-disponibile')).toEqual({ tipo: 'non-disponibile', richiesta: 'elenco', motivo: 'mac_scollegato' });
  const mac = await apri('mac'), app = await apri('app');
  app.posta.manda({ tipo: 'elenco' });
  expect(await mac.posta.prossimo((v) => v.tipo === 'elenco')).toEqual({ tipo: 'elenco' });
  mac.posta.manda({ tipo: 'elenco', sessioni: [{ id: S, titolo: 'Robottino', cartella: '/Users/x/robottino', ultimo: 1, attiva: false, telefono: false, lavora: false, attesa: false }] });
  expect((await app.posta.prossimo((v) => v.tipo === 'elenco')).sessioni[0].titolo).toBe('Robottino');
  app.posta.manda({ tipo: 'cronologia', sessione: S, prima: 10 });
  expect(await mac.posta.prossimo((v) => v.tipo === 'cronologia')).toEqual({ tipo: 'cronologia', sessione: S, prima: 10 });
  mac.posta.manda({ tipo: 'cronologia', sessione: S, voci: [{ ruolo: 'claude', testo: 'Fatto.' }], inizio: 9, totale: 12 });
  expect((await app.posta.prossimo((v) => v.tipo === 'cronologia')).voci).toEqual([{ ruolo: 'claude', testo: 'Fatto.' }]);
  app.posta.manda({ tipo: 'interrompi', sessione: S });
  expect(await mac.posta.prossimo((v) => v.tipo === 'interrompi')).toEqual({ tipo: 'interrompi', sessione: S });
});

it('una sessione ripresa come copia: l’app passa alla copia e la sessione guardata si aggiorna', async () => {
  const mac = await apri('mac'), app = await apri('app');
  app.posta.manda({ tipo: 'guardo', sessione: S });
  app.posta.manda({ tipo: 'messaggio', id: 'c1', testo: 'continua', sessione: S });
  await mac.posta.prossimo((v) => v.tipo === 'messaggio');
  mac.posta.manda({ tipo: 'ricevuto', id: 'c1', sessione: S2, da: S });
  expect(await app.posta.prossimo((v) => v.tipo === 'spostata')).toEqual({ tipo: 'spostata', da: S, a: S2 });
  expect(await app.posta.prossimo((v) => v.tipo === 'consegnato')).toEqual({ tipo: 'consegnato', id: 'c1', sessione: S2 });
  const stub = config.PONTE.getByName('principale');
  await runInDurableObject(stub, async (_o: any, stato: DurableObjectState) => {
    expect(stato.getWebSockets('app').map((ws) => ws.deserializeAttachment().guardo).filter(Boolean)).toContain(S2);
  });
});

it('«Continua sul Mac»: la richiesta arriva al Mac, l’esito all’app, e la sessione guardata segue il nuovo id', async () => {
  const sola = await apri('app');
  sola.posta.manda({ tipo: 'passa', sessione: S });
  expect(await sola.posta.prossimo((v) => v.tipo === 'non-disponibile')).toEqual({ tipo: 'non-disponibile', richiesta: 'passa', motivo: 'mac_scollegato' });
  const mac = await apri('mac'), app = await apri('app');
  app.posta.manda({ tipo: 'guardo', sessione: S });
  app.posta.manda({ tipo: 'passa', sessione: S });
  expect(await mac.posta.prossimo((v) => v.tipo === 'passa')).toEqual({ tipo: 'passa', sessione: S });
  mac.posta.manda({ tipo: 'passata', sessione: S, ok: false, motivo: 'al_lavoro' });
  expect(await app.posta.prossimo((v) => v.tipo === 'passata')).toEqual({ tipo: 'passata', sessione: S, ok: false, motivo: 'al_lavoro' });
  mac.posta.manda({ tipo: 'passata', sessione: S, ok: true, a: S2 });
  expect(await app.posta.prossimo((v) => v.tipo === 'passata' && v.ok)).toEqual({ tipo: 'passata', sessione: S, ok: true, a: S2 });
  const stub = config.PONTE.getByName('principale');
  await runInDurableObject(stub, async (_o: any, stato: DurableObjectState) => {
    expect(stato.getWebSockets('app').map((ws) => ws.deserializeAttachment().guardo).filter(Boolean)).toContain(S2);
  });
});

// --- orologio: richieste semplici al posto del collegamento sempre aperto ---------------------------------------------
const orologio = (percorso: string, token: string | null = APP, corpo?: unknown) => worker.fetch(new Request('https://claudevoce.test/api/orologio/' + percorso, {
  method: corpo === undefined ? 'GET' : 'POST', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}) }, ...(corpo === undefined ? {} : { body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) }),
}), config);

it('orologio: serve la chiave dell’app; senza Mac lo dice; l’elenco arriva dal Mac', async () => {
  expect((await orologio('elenco', null)).status).toBe(401);
  expect((await orologio('elenco', MAC)).status).toBe(401);
  expect((await orologio('eventi?dopo=0', MAC)).status).toBe(401);
  expect((await orologio('permesso', MAC, { id: 'abcde', scelta: 'si' })).status).toBe(401);
  const senza = await orologio('elenco');
  expect(senza.status).toBe(503); expect(await senza.json()).toEqual({ ok: false, motivo: 'mac_scollegato' });
  const mac = await apri('mac');
  mac.posta.manda({ tipo: 'ciao', cartella: 'MacBook' });
  const attesa = orologio('elenco');
  expect(await mac.posta.prossimo((v) => v.tipo === 'elenco')).toEqual({ tipo: 'elenco' });
  mac.posta.manda({ tipo: 'elenco', sessioni: [{ id: S, titolo: 'Robottino', cartella: '/Users/x/robottino', ultimo: 1, attiva: true, telefono: false, lavora: false, attesa: false, fissata: true, remota: true, laterale: false, alMac: true, passo: 'Bash: Lancia i test', segreto: 1 }] });
  const r = await attesa;
  expect(r.status).toBe(200); expect(r.headers.get('cache-control')).toBe('no-store');
  const corpo = await r.json() as any;
  expect(corpo.ok).toBe(true); expect(corpo.mac).toEqual({ collegato: true, cartella: 'MacBook' });
  expect(corpo.sessioni).toEqual([{ id: S, titolo: 'Robottino', cartella: '/Users/x/robottino', ultimo: 1, attiva: true, telefono: false, lavora: false, attesa: false, fissata: true, remota: true, laterale: false, alMac: true, passo: 'Bash: Lancia i test', modo: 'default', modello: '', impegno: '', daPassare: false }]);
  expect((await orologio('altro')).status).toBe(404);
});

it('orologio: legge gli eventi salvati, di una sessione sola se la indica', async () => {
  const mac = await apri('mac');
  mac.posta.manda({ tipo: 'evento', id: 1, voce: { tipo: 'risposta', sessione: S, testo: 'Fatto in S.', ora: new Date().toISOString() } });
  mac.posta.manda({ tipo: 'evento', id: 2, voce: { tipo: 'risposta', sessione: S2, testo: 'Fatto in S2.', ora: new Date().toISOString() } });
  await mac.posta.prossimo((v) => v.tipo === 'salvato' && v.id === 2);
  const tutti = await (await orologio('eventi?dopo=0')).json() as any;
  expect(tutti.ok).toBe(true); expect(tutti.eventi.length).toBeGreaterThanOrEqual(2); expect(tutti.ultimo).toBe(tutti.eventi.at(-1).seq);
  const soloS = await (await orologio('eventi?dopo=0&sessione=' + S)).json() as any;
  expect(soloS.eventi.some((e: any) => e.voce.sessione === S2)).toBe(false); expect(tutti.eventi.some((e: any) => e.voce.sessione === S2)).toBe(true); expect(soloS.eventi.at(-1).voce.testo).toBe('Fatto in S.');
  expect((await (await orologio('eventi?dopo=' + tutti.ultimo)).json() as any).eventi).toEqual([]);
  expect((await orologio('eventi?dopo=-1')).status).toBe(400);
  expect((await orologio('eventi?dopo=0&sessione=x')).status).toBe(400);
});

it('orologio: «Consenti» e «Nega» vanno al Mac e l’esito è quello del Mac, mai un sì finto', async () => {
  expect((await orologio('permesso', APP, { id: 'abcde', scelta: 'forse' })).status).toBe(400);
  expect((await orologio('permesso', APP, '{rotto')).status).toBe(400);
  const senza = await orologio('permesso', APP, { id: 'abcde', scelta: 'si' });
  expect(senza.status).toBe(503); expect(await senza.json()).toEqual({ ok: false, motivo: 'mac_scollegato' });
  const mac = await apri('mac');
  const si = orologio('permesso', APP, { id: 'abcde', scelta: 'si', altro: 1 });
  expect(await mac.posta.prossimo((v) => v.tipo === 'permesso')).toEqual({ tipo: 'permesso', id: 'abcde', scelta: 'si' });
  mac.posta.manda({ tipo: 'esito-permesso', id: 'abcde', ok: true });
  expect(await (await si).json()).toEqual({ ok: true });
  const no = orologio('permesso', APP, { id: 'fghij', scelta: 'no' });
  await mac.posta.prossimo((v) => v.tipo === 'permesso' && v.id === 'fghij');
  mac.posta.manda({ tipo: 'esito-permesso', id: 'fghij', ok: false, motivo: 'nessuna richiesta aperta con questo id' });
  const r = await no;
  expect(r.status).toBe(503); expect(await r.json()).toEqual({ ok: false, motivo: 'nessuna richiesta aperta con questo id' });
});

it('orologio: le ultime voci della chat arrivano dal Mac, poche e accorciate', async () => {
  expect((await orologio('cronologia?sessione=x')).status).toBe(400);
  expect((await orologio('cronologia?sessione=' + S, MAC)).status).toBe(401);
  expect((await orologio('cronologia?sessione=' + S)).status).toBe(503);
  const mac = await apri('mac');
  const attesa = orologio('cronologia?sessione=' + S);
  expect(await mac.posta.prossimo((v) => v.tipo === 'cronologia')).toEqual({ tipo: 'cronologia', sessione: S });
  const voci = Array.from({ length: 20 }, (_, i) => ({ ruolo: i % 2 ? 'claude' : 'utente', testo: i === 19 ? 'x'.repeat(900) : 'voce ' + i }));
  mac.posta.manda({ tipo: 'cronologia', sessione: S, voci, inizio: 30, totale: 50 });
  const r = await attesa, corpo = await r.json() as any;
  expect(r.status).toBe(200);
  expect([corpo.voci.length, corpo.inizio, corpo.totale, corpo.voci[0].testo]).toEqual([14, 36, 50, 'voce 6']);
  expect(corpo.voci.at(-1).testo.length).toBe(601);
});

it('modalità e modello: dall’app e dall’orologio vanno al Mac, e l’esito è quello del Mac', async () => {
  expect((await orologio('imposta', MAC, { sessione: S, modo: 'auto' })).status).toBe(401);
  expect((await orologio('imposta', APP, { sessione: S, modo: 'dontAsk' })).status).toBe(400);
  const senza = await orologio('imposta', APP, { sessione: S, modo: 'auto' });
  expect(senza.status).toBe(503); expect(await senza.json()).toEqual({ ok: false, motivo: 'mac_scollegato' });
  const mac = await apri('mac'), app = await apri('app');
  app.posta.manda({ tipo: 'imposta', sessione: S, modello: 'claude-sonnet-5-5' });
  expect(await mac.posta.prossimo((v) => v.tipo === 'imposta')).toEqual({ tipo: 'imposta', sessione: S, modello: 'claude-sonnet-5-5' });
  mac.posta.manda({ tipo: 'impostata', sessione: S, modo: 'default', modello: 'claude-sonnet-5-5', impegno: 'high', ok: true });
  expect(await app.posta.prossimo((v) => v.tipo === 'impostata')).toEqual({ tipo: 'impostata', sessione: S, modo: 'default', modello: 'claude-sonnet-5-5', impegno: 'high', ok: true });
  const dallOrologio = orologio('imposta', APP, { sessione: S, modo: 'auto' });
  expect(await mac.posta.prossimo((v) => v.tipo === 'imposta' && v.modo === 'auto')).toEqual({ tipo: 'imposta', sessione: S, modo: 'auto' });
  mac.posta.manda({ tipo: 'impostata', sessione: S, modo: 'default', modello: 'claude-sonnet-5-5', ok: false, motivo: 'rifiutato_da_claude' });
  const r = await dallOrologio;
  expect(r.status).toBe(503); expect(await r.json()).toEqual({ ok: false, modo: 'default', modello: 'claude-sonnet-5-5', impegno: '', motivo: 'rifiutato_da_claude' });
});

it('troppi messaggi in un minuto non arrivano al Mac', async () => {
  const mac = await apri('mac'), app = await apri('app');
  for (let i = 0; i < LIMITI.messaggiAlMinuto; i++) {
    app.posta.manda({ tipo: 'messaggio', id: 'n' + i, testo: 'm', sessione: S });
    await mac.posta.prossimo((v) => v.id === 'n' + i);
    mac.posta.manda({ tipo: 'ricevuto', id: 'n' + i });
    await app.posta.prossimo((v) => v.id === 'n' + i);
    await new Promise((r) => setTimeout(r, 40));
  }
  app.posta.manda({ tipo: 'messaggio', id: 'oltre', testo: 'm', sessione: S });
  expect(await app.posta.prossimo((v) => v.id === 'oltre')).toEqual({ tipo: 'non-consegnato', id: 'oltre', motivo: 'troppi_messaggi' });
});

it('chi tace per più di un minuto viene chiuso', async () => {
  const app = await apri('app');
  const stub = config.PONTE.getByName('principale');
  await runInDurableObject(stub, async (_o: any, stato: DurableObjectState) => {
    for (const ws of stato.getWebSockets('app')) { const s = ws.deserializeAttachment(); s.visto = 0; ws.serializeAttachment(s); }
  });
  await runDurableObjectAlarm(stub);
  expect((await app.posta.chiusa())?.reason).toBe('silenzio');
});
