import { DurableObject } from 'cloudflare:workers';
import { ID_SESSIONE, LIMITI, dallApp, dalMac, type InfoSessione, type Voce , type VoceCronologia } from './protocollo';
import { VOCE, dallAppVoce, daOpenAI, dataOggi, inizio, perLaVoce, risultatoStrumento, salutoOpenAI } from './voce';
import { VOCI, VOCE_OPENAI_PREDEFINITA, VOCE_PREDEFINITA, sceltaVoce, type SceltaVoce } from './voci';
import { ELEVEN, audioPerEleven, configAgente, contestoEleven, daEleven, perLaVoceEleven, pongEleven, risultatoStrumentoEleven, salutoEleven, strumentiEleven } from './eleven';

type Ruolo = 'mac' | 'app';
type Stato = {
  ruolo: Ruolo; nato: number; visto: number; finestra: number; frame: number;
  cartella?: string;                                // solo mac
  arrivi?: number[];                                // solo app: ore dei messaggi dell'ultimo minuto
  inAttesa?: { id: string; fino: number }[];        // solo app: messaggi mandati al Mac e non ancora confermati
  guardo?: string;                                  // solo app: la sessione aperta sullo schermo (la voce scrive lì)
  chiuso?: boolean;
};
type SegretiVoce = { OPENAI_API_KEY?: string; OPENAI_LIVE_URL?: string; ELEVENLABS_API_KEY?: string; ELEVENLABS_URL?: string };
type AttesaVoce = { callId: string; testo: string; timer: ReturnType<typeof setTimeout> };

// Il ponte: un solo Mac e una sola app alla volta. Un collegamento nuovo dello stesso ruolo sostituisce il vecchio
// (un telefono che si ricollega, un Mac riavviato). Gli eventi del Mac per l'app sono salvati (ultimi 300, ognuno con
// la sua sessione di Claude Code), così l'app che si ricollega riprende da dove era. Elenco delle sessioni e
// cronologia passano dal Mac all'app senza essere salvati.
// La voce (una chiamata alla volta) vive qui perché parla con il Mac: l'app apre /api/voce, il ponte apre la sessione
// gpt-live-1 e fa da tramite. Questi due collegamenti non vanno in ibernazione (restano in memoria finché la chiamata dura).
const OROLOGIO = { voci: 14, testo: 600 };   // quante voci di chat vanno all'orologio, e quanto lunghe
export class Ponte extends DurableObject<Env> {
  private openai?: WebSocket;            // il collegamento con il fornitore della voce (OpenAI oppure ElevenLabs)
  private fornitore: 'openai' | 'elevenlabs' = 'openai';   // quello della chiamata in corso
  private voceApp?: WebSocket;
  private vocePronta = false;
  // Le cose che la voce deve dire (passi, risposte, permessi) aspettano che abbia finito la frase in corso: mandate
  // subito la interrompevano a metà (utente, 2 dicembre 2026: «deve continuare la lettura precedente»).
  private voceScelteProssime?: { modo?: string; modello?: string; impegno?: string };   // della chiamata che si sta aprendo
  private voceScelte?: { modo?: string; modello?: string; impegno?: string };          // della chiamata in corso
  private daDire: { valore: unknown; passo: boolean; quando: number }[] = [];
  private daDireTimer?: ReturnType<typeof setTimeout>;
  private fineParlato = 0;        // quando, a occhio, la voce finisce di dire l'audio già arrivato
  private ultimoPassoDetto = 0;   // quando la voce ha detto l'ultimo passo o l'ultima risposta di Claude Code
  private voceTimer?: ReturnType<typeof setTimeout>;
  private voceFinestra = { inizio: 0, frame: 0, byte: 0 };
  private attese = new Map<string, AttesaVoce>();   // messaggi detti a voce, in attesa della conferma del Mac
  // L'orologio (Apple Watch) non tiene un collegamento sempre aperto: chiede con richieste semplici e aspetta qui la
  // risposta del Mac. La chiamata vocale dall'orologio dice lei in quale sessione scrivere (voceSessione).
  private voceSessione?: string;
  private voceBenvenuto = false;         // la chiamata vuole una frase di benvenuto appena la voce è pronta
  // Il riassunto della chiamata in corso (e, salvato, dell'ultima): serve a capire da lontano che cosa è successo.
  // Solo numeri e nomi tecnici: niente audio, niente testi.
  private chiamata?: { inizio: number; fornitore: string; conSessione: boolean; benvenuto: boolean; pronta: boolean; salutoChiesto: boolean; audioDallApp: number; audioVersoApp: number; testiVoce: number; strumenti: number };
  private atteseElenco: ((sessioni: InfoSessione[] | null) => void)[] = [];
  private atteseCronologia = new Map<string, ((pagina: { voci: VoceCronologia[]; inizio: number; totale: number } | null) => void)[]>();
  private attesePermesso = new Map<string, (esito: { ok: boolean; motivo?: string }) => void>();
  private atteseImposta = new Map<string, (esito: { ok: boolean; motivo?: string; modo?: string; modello?: string; impegno?: string }) => void>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS eventi (seq INTEGER PRIMARY KEY AUTOINCREMENT, voce TEXT NOT NULL)');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS impostazioni (chiave TEXT PRIMARY KEY, valore TEXT NOT NULL)');
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private stato(ws: WebSocket): Stato { return ws.deserializeAttachment(); }
  private salva(ws: WebSocket, s: Stato) { ws.serializeAttachment(s); }
  private vivi(ruolo?: Ruolo) {
    return this.ctx.getWebSockets(ruolo).filter((ws) => ws.readyState === 1 && !this.stato(ws)?.chiuso);
  }
  private manda(ws: WebSocket | undefined, valore: unknown) { if (ws) try { ws.send(JSON.stringify(valore)); } catch {} }
  private chiudi(ws: WebSocket, motivo: string) {
    const s = this.stato(ws); if (s) this.salva(ws, { ...s, chiuso: true });
    try { ws.close(1000, motivo); } catch {}
    if (s && !s.chiuso) this.dopoChiusura(s);
  }
  private dopoChiusura(s: Stato) {
    if (s.ruolo === 'mac') {
      this.manda(this.vivi('app')[0], { tipo: 'mac', collegato: false });
      this.fallisciAttese('mac_scollegato');
      for (const id of [...this.attese.keys()]) this.chiudiAttesa(id, 'Il Mac si è scollegato prima di confermare: Claude Code non ha ricevuto il messaggio.');
    }
    else this.manda(this.vivi('mac')[0], { tipo: 'app', collegata: false });
  }
  // Messaggi non confermati: l'app lo sa, nessun successo finto.
  private fallisciAttese(motivo: string, soloScaduti = false) {
    const app = this.vivi('app')[0]; if (!app) return;
    const s = this.stato(app), adesso = Date.now(), restano: Stato['inAttesa'] = [];
    for (const a of s.inAttesa ?? []) {
      if (soloScaduti && a.fino > adesso) restano.push(a);
      else this.manda(app, { tipo: 'non-consegnato', id: a.id, motivo });
    }
    this.salva(app, { ...s, inAttesa: restano });
  }
  private infoMac() {
    const mac = this.vivi('mac')[0];
    return mac ? { collegato: true, cartella: this.stato(mac).cartella ?? '' } : { collegato: false };
  }

  statoPonte() {
    let ultima: unknown = null; try { ultima = JSON.parse(this.impostazione('ultima-chiamata') ?? 'null'); } catch {}
    let chiamate: unknown = []; try { chiamate = JSON.parse(this.impostazione('chiamate') ?? '[]'); } catch {}
    return { mac: this.infoMac(), app: this.vivi('app').length > 0, voce: !!this.voceApp, ultimaChiamata: this.chiamata ? { ...this.chiamata, inCorso: true } : ultima, chiamate };
  }

  async fetch(request: Request) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket richiesto', { status: 426 });
    const ruolo = request.headers.get('x-claudevoce-ruolo');
    if (ruolo === 'voce') {
      // Permessi, modello e impegno scelti per la chiamata: passano dallo stesso controllo del comando «imposta».
      let scelte: unknown = null; try { scelte = JSON.parse(request.headers.get('x-claudevoce-scelte') ?? 'null'); } catch {}
      const prova = scelte && typeof scelte === 'object' ? dallApp({ tipo: 'imposta', sessione: '00000000-0000-4000-8000-000000000000', ...(scelte as object) }) : null;
      this.voceScelteProssime = prova && prova.tipo === 'imposta' ? { ...(prova.modo ? { modo: prova.modo } : {}), ...(prova.modello ? { modello: prova.modello } : {}), ...(prova.impegno ? { impegno: prova.impegno } : {}) } : undefined;
    }
    if (ruolo === 'voce') { const s = request.headers.get('x-claudevoce-sessione') ?? ''; return this.apriVoce(ID_SESSIONE.test(s) ? s : undefined, request.headers.get('x-claudevoce-benvenuto') !== '0'); }
    if (ruolo !== 'mac' && ruolo !== 'app') return new Response(null, { status: 403 });
    for (const vecchio of this.vivi(ruolo)) this.chiudi(vecchio, 'sostituito');
    const coppia = new WebSocketPair(), server = coppia[1];
    this.ctx.acceptWebSocket(server, [ruolo]);
    const adesso = Date.now();
    this.salva(server, { ruolo, nato: adesso, visto: adesso, finestra: adesso, frame: 0, ...(ruolo === 'app' ? { arrivi: [], inAttesa: [] } : {}) });
    await this.ctx.storage.setAlarm(adesso + LIMITI.allarmeMs);
    if (ruolo === 'app') {
      this.manda(server, { tipo: 'collegato', ruolo, mac: this.infoMac() });
      this.manda(this.vivi('mac')[0], { tipo: 'app', collegata: true });
    } else {
      this.manda(server, { tipo: 'collegato', ruolo, app: this.vivi('app').length > 0 });
    }
    return new Response(null, { status: 101, webSocket: coppia[0] });
  }

  webSocketMessage(ws: WebSocket, messaggio: string | ArrayBuffer) {
    const s = this.stato(ws), adesso = Date.now();
    if (!s || s.chiuso) return;
    if (adesso - s.finestra >= 1000) { s.finestra = adesso; s.frame = 0; }
    s.visto = adesso; s.frame++;
    if (s.frame > LIMITI.framePerSecondo) { this.chiudi(ws, 'troppi_messaggi'); return; }
    this.salva(ws, s);
    if (typeof messaggio !== 'string' || messaggio.length > LIMITI.frame) { this.chiudi(ws, 'messaggio_non_valido'); return; }
    let valore: unknown;
    try { valore = JSON.parse(messaggio); } catch { this.chiudi(ws, 'json_non_valido'); return; }
    if (s.ruolo === 'mac') this.dalMac(ws, s, valore); else this.dallApp(ws, s, valore);
  }

  private dalMac(ws: WebSocket, s: Stato, valore: unknown) {
    const m = dalMac(valore); if (!m) { this.chiudi(ws, 'evento_non_valido'); return; }
    const app = this.vivi('app')[0];
    if (m.tipo === 'ciao') { this.salva(ws, { ...s, cartella: m.cartella }); this.manda(app, { tipo: 'mac', collegato: true, cartella: m.cartella }); return; }
    if (m.tipo === 'elenco') { for (const ok of this.atteseElenco.splice(0)) ok(m.sessioni); this.manda(app, m); return; }
    if (m.tipo === 'cronologia') {
      for (const ok of this.atteseCronologia.get(m.sessione) ?? []) ok({ voci: m.voci, inizio: m.inizio, totale: m.totale });
      this.atteseCronologia.delete(m.sessione);
      this.manda(app, m); return;
    }
    if (m.tipo === 'passata') {
      // La sessione è passata all'app Claude del Mac: se cambia id, la voce segue quello nuovo.
      this.manda(app, m);
      if (m.ok && m.a && app && this.stato(app).guardo === m.sessione) this.salva(app, { ...this.stato(app), guardo: m.a });
      return;
    }
    if (m.tipo === 'impostata') {
      const dallOrologio = this.atteseImposta.get(m.sessione);
      if (dallOrologio) { this.atteseImposta.delete(m.sessione); dallOrologio({ ok: m.ok, modo: m.modo, modello: m.modello, impegno: m.impegno, ...(m.motivo ? { motivo: m.motivo } : {}) }); }
      this.manda(app, m);
      return;
    }
    if (m.tipo === 'evento') {
      const seq = this.registra(m.voce);
      this.manda(ws, { tipo: 'salvato', id: m.id });
      this.manda(app, { tipo: 'evento', seq, voce: m.voce });
      // Alla voce arrivano solo gli eventi della sessione che l'utente ha aperto nell'app.
      const guardo = this.sessioneDellaVoce();
      if (this.vocePronta && (!m.voce.sessione || m.voce.sessione === guardo)) {
        // I passi si dicono a voce, ma non a raffica: uno ogni VOCE.passoOgniMs, gli altri arrivano in silenzio.
        const adesso = Date.now(), passoDaDire = m.voce.tipo === 'aggiornamento' && adesso - this.ultimoPassoDetto >= VOCE.passoOgniMs;
        const perVoce = this.fornitore === 'elevenlabs' ? perLaVoceEleven(m.voce, passoDaDire) : perLaVoce(m.voce, passoDaDire);
        const parlato = !!perVoce && (perVoce.type === 'session.commentary.append' || perVoce.type === 'user_message');
        if (perVoce && !parlato) this.mandaOpenAI(perVoce);
        else if (perVoce) { this.ultimoPassoDetto = adesso; this.accodaDaDire(perVoce, m.voce.tipo === 'aggiornamento'); }
      }
      return;
    }
    if (m.tipo === 'ricevuto' || m.tipo === 'rifiutato') {
      // Riprendere una sessione aperta altrove ne crea una copia con un id nuovo: l'app passa alla copia.
      if (m.tipo === 'ricevuto' && m.da && m.sessione) {
        this.manda(app, { tipo: 'spostata', da: m.da, a: m.sessione });
        if (app && this.stato(app).guardo === m.da) this.salva(app, { ...this.stato(app), guardo: m.sessione });
      }
      const attesa = this.attese.get(m.id);
      if (attesa) {
        if (m.tipo === 'ricevuto') {
          const v: Voce = { tipo: 'domanda', origine: 'voce', testo: attesa.testo, ...(m.sessione ? { sessione: m.sessione } : {}), ora: new Date().toISOString() };
          this.manda(app, { tipo: 'evento', seq: this.registra(v), voce: v });
          this.chiudiAttesa(m.id, 'Consegnato a Claude Code. La sua risposta arriverà più tardi: la riferirai quando arriva.');
        } else this.chiudiAttesa(m.id, 'Claude Code non ha ricevuto il messaggio: ' + m.motivo);
        return;
      }
      if (!app) return;
      const sa = this.stato(app), inAttesa = sa.inAttesa?.find((a) => a.id === m.id); if (!inAttesa) return;
      this.salva(app, { ...sa, inAttesa: sa.inAttesa!.filter((a) => a.id !== m.id) });
      this.manda(app, m.tipo === 'ricevuto' ? { tipo: 'consegnato', id: m.id, ...(m.sessione ? { sessione: m.sessione } : {}) } : { tipo: 'non-consegnato', id: m.id, motivo: m.motivo });
      return;
    }
    const dallOrologio = this.attesePermesso.get(m.id);
    if (dallOrologio) { this.attesePermesso.delete(m.id); dallOrologio({ ok: m.ok, ...(m.motivo ? { motivo: m.motivo } : {}) }); }
    this.manda(app, { tipo: 'esito-permesso', id: m.id, ok: m.ok, motivo: m.motivo });
  }

  // --- impostazioni: la voce scelta (vale per telefono e orologio) ---------------------------------------------------
  private impostazione(chiave: string): string | undefined {
    return this.ctx.storage.sql.exec<{ valore: string }>('SELECT valore FROM impostazioni WHERE chiave = ?', chiave).toArray()[0]?.valore;
  }
  private impostazioneNuova(chiave: string, valore: string) {
    this.ctx.storage.sql.exec('INSERT INTO impostazioni (chiave, valore) VALUES (?, ?) ON CONFLICT(chiave) DO UPDATE SET valore = excluded.valore', chiave, valore);
  }
  private voceScelta(): SceltaVoce {
    let salvata: unknown; try { salvata = JSON.parse(this.impostazione('voce') ?? 'null'); } catch {}
    return sceltaVoce(salvata) ?? VOCE_PREDEFINITA;
  }
  // Che cosa si può scegliere e che cosa è scelto. «pronti» dice quali fornitori hanno la loro chiave sul servizio.
  preferenzeVoce() {
    const env = this.env as Env & SegretiVoce;
    return { scelta: this.voceScelta(), voci: VOCI, pronti: { elevenlabs: !!env.ELEVENLABS_API_KEY && !!this.impostazione('agente-eleven'), openai: !!env.OPENAI_API_KEY } };
  }
  // Cambiare voce. Con ElevenLabs la voce sta nell'agente: la si cambia lì e si rilegge per conferma; se non è
  // confermata non si salva niente (mai dire «fatto» se l'agente parla ancora con la voce di prima).
  async scegliVoce(valore: unknown): Promise<{ ok: true; scelta: SceltaVoce } | { ok: false; motivo: string }> {
    const scelta = sceltaVoce(valore);
    if (!scelta) return { ok: false, motivo: 'voce_non_valida' };
    const agente = this.impostazione('agente-eleven');
    if (scelta.fornitore === 'elevenlabs' && agente) {
      try {
        await this.eleven('/v1/convai/agents/' + encodeURIComponent(agente), { method: 'PATCH', body: JSON.stringify({ conversation_config: { tts: { voice_id: scelta.voce } } }) });
        const dopo = await this.eleven('/v1/convai/agents/' + encodeURIComponent(agente));
        if (dopo?.conversation_config?.tts?.voice_id !== scelta.voce) return { ok: false, motivo: 'voce_non_confermata' };
      } catch { return { ok: false, motivo: 'voce_non_aggiornata' }; }
    }
    this.impostazioneNuova('voce', JSON.stringify(scelta));
    return { ok: true, scelta };
  }

  // --- ElevenLabs: richieste al servizio (con la chiave del Worker) e preparazione dell'agente --------------------------
  private async eleven(percorso: string, init: RequestInit = {}): Promise<any> {
    const env = this.env as Env & SegretiVoce;
    if (!env.ELEVENLABS_API_KEY) throw new Error('elevenlabs_senza_chiave');
    const r = await fetch((env.ELEVENLABS_URL || ELEVEN.base) + percorso, { ...init, headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`elevenlabs_${init.method ?? 'GET'}_${r.status}`);
    return r.json();
  }
  // Crea (o aggiorna) l'agente «ClaudeVoce» e i suoi due strumenti sull'account ElevenLabs dell'utente. Si fa solo su
  // richiesta. L'identificativo dell'agente non è un segreto: resta nelle impostazioni del Ponte.
  async preparaEleven(): Promise<{ ok: true; agente: string; creato: boolean; voce: string } | { ok: false; motivo: string }> {
    try {
      const scelta = this.voceScelta(), voce = scelta.fornitore === 'elevenlabs' ? scelta.voce : VOCE_PREDEFINITA.voce;
      const esistenti: any[] = (await this.eleven('/v1/convai/tools'))?.tools ?? [];
      const strumenti: string[] = [];
      for (const t of strumentiEleven()) {
        const gia = esistenti.find((x) => x?.tool_config?.name === t.name && x?.tool_config?.type === 'client');
        const id = gia
          ? (await this.eleven('/v1/convai/tools/' + encodeURIComponent(gia.id), { method: 'PATCH', body: JSON.stringify({ tool_config: t }) }))?.id ?? gia.id
          : (await this.eleven('/v1/convai/tools', { method: 'POST', body: JSON.stringify({ tool_config: t }) }))?.id;
        if (typeof id !== 'string' || !id) return { ok: false, motivo: 'strumento_non_creato' };
        strumenti.push(id);
      }
      const config = configAgente(voce, strumenti);
      let agente = this.impostazione('agente-eleven'), creato = false;
      if (agente) {
        try { await this.eleven('/v1/convai/agents/' + encodeURIComponent(agente), { method: 'PATCH', body: JSON.stringify(config) }); }
        catch (e) { if (String((e as Error).message).endsWith('_404')) agente = undefined; else throw e; }
      }
      if (!agente) {
        agente = (await this.eleven('/v1/convai/agents/create', { method: 'POST', body: JSON.stringify(config) }))?.agent_id;
        if (typeof agente !== 'string' || !agente) return { ok: false, motivo: 'agente_non_creato' };
        creato = true;
      }
      this.impostazioneNuova('agente-eleven', agente);
      console.log(JSON.stringify({ evento: 'voce.eleven_preparata', creato }));
      return { ok: true, agente, creato, voce };
    } catch (e) { return { ok: false, motivo: String((e as Error).message ?? 'errore').slice(0, 80) }; }
  }

  // --- orologio: richieste semplici, con la chiave dell'app (controllata in index.ts) ------------------------------
  // La sessione in cui scrive la voce: quella detta dall'orologio all'apertura della chiamata, altrimenti quella
  // aperta nell'app del telefono.
  private sessioneDellaVoce() {
    if (this.voceSessione) return this.voceSessione;
    const app = this.vivi('app')[0];
    return app ? this.stato(app).guardo : undefined;
  }
  async elencoPerOrologio(): Promise<{ ok: true; mac: { collegato: boolean; cartella?: string }; sessioni: InfoSessione[] } | { ok: false; motivo: string }> {
    const mac = this.vivi('mac')[0];
    if (!mac) return { ok: false, motivo: 'mac_scollegato' };
    if (this.atteseElenco.length >= 5) return { ok: false, motivo: 'troppe_richieste' };
    const sessioni = await new Promise<InfoSessione[] | null>((ok) => {
      const timer = setTimeout(() => { const i = this.atteseElenco.indexOf(fine); if (i >= 0) this.atteseElenco.splice(i, 1); ok(null); }, 8000);
      const fine = (v: InfoSessione[] | null) => { clearTimeout(timer); ok(v); };
      this.atteseElenco.push(fine);
      this.manda(mac, { tipo: 'elenco' });
    });
    return sessioni ? { ok: true, mac: this.infoMac(), sessioni } : { ok: false, motivo: 'nessuna_risposta' };
  }
  // Le ultime voci della chat di una sessione, per l'orologio: poche e accorciate (lo schermo è piccolo). Sola lettura.
  async cronologiaPerOrologio(sessione: string): Promise<{ ok: true; sessione: string; voci: VoceCronologia[]; inizio: number; totale: number } | { ok: false; motivo: string }> {
    const mac = this.vivi('mac')[0];
    if (!mac) return { ok: false, motivo: 'mac_scollegato' };
    const coda = this.atteseCronologia.get(sessione) ?? [];
    if (coda.length >= 3 || this.atteseCronologia.size >= 10) return { ok: false, motivo: 'troppe_richieste' };
    const pagina = await new Promise<{ voci: VoceCronologia[]; inizio: number; totale: number } | null>((ok) => {
      const timer = setTimeout(() => { const c = this.atteseCronologia.get(sessione) ?? [], i = c.indexOf(fine); if (i >= 0) c.splice(i, 1); if (!c.length) this.atteseCronologia.delete(sessione); ok(null); }, 8000);
      const fine = (v: { voci: VoceCronologia[]; inizio: number; totale: number } | null) => { clearTimeout(timer); ok(v); };
      coda.push(fine); this.atteseCronologia.set(sessione, coda);
      if (coda.length === 1) this.manda(mac, { tipo: 'cronologia', sessione });
    });
    if (!pagina) return { ok: false, motivo: 'nessuna_risposta' };
    const voci = pagina.voci.slice(-OROLOGIO.voci).map((v) => ({ ...v, testo: v.testo.length > OROLOGIO.testo ? v.testo.slice(0, OROLOGIO.testo) + '…' : v.testo }));
    return { ok: true, sessione, voci, inizio: pagina.inizio + pagina.voci.length - voci.length, totale: pagina.totale };
  }
  // Gli eventi salvati dopo «dopo» (al massimo 100), di una sessione sola se indicata. Sola lettura.
  eventiPerOrologio(dopo: number, sessione?: string) {
    const righe = this.ctx.storage.sql.exec<{ seq: number; voce: string }>('SELECT seq, voce FROM eventi WHERE seq > ? ORDER BY seq', dopo).toArray()
      .map((r) => ({ seq: r.seq, voce: JSON.parse(r.voce) as Voce })).filter((r) => !sessione || !r.voce.sessione || r.voce.sessione === sessione).slice(-100);
    return { ok: true as const, ultimo: this.ultimo(), mac: this.infoMac(), voce: !!this.voceApp, eventi: righe };
  }
  // Un «Consenti» o «Nega» toccato sull'orologio: va al Mac come dall'app, e si aspetta il suo esito (mai un sì finto).
  async permessoDaOrologio(valore: unknown): Promise<{ ok: boolean; motivo?: string }> {
    const m = dallApp(valore);
    if (!m || m.tipo !== 'permesso') return { ok: false, motivo: 'richiesta_non_valida' };
    const mac = this.vivi('mac')[0];
    if (!mac) return { ok: false, motivo: 'mac_scollegato' };
    if (this.attesePermesso.has(m.id) || this.attesePermesso.size >= 10) return { ok: false, motivo: 'troppe_richieste' };
    return new Promise((ok) => {
      const timer = setTimeout(() => { this.attesePermesso.delete(m.id); ok({ ok: false, motivo: 'nessuna_risposta' }); }, 8000);
      this.attesePermesso.set(m.id, (esito) => { clearTimeout(timer); ok(esito); });
      this.manda(mac, m);
    });
  }

  // Modalità dei permessi o modello scelti sull'orologio: vanno al Mac come dall'app, e si aspetta il suo esito.
  async impostaDaOrologio(valore: unknown): Promise<{ ok: boolean; motivo?: string; modo?: string; modello?: string; impegno?: string }> {
    const m = dallApp(valore);
    if (!m || m.tipo !== 'imposta') return { ok: false, motivo: 'richiesta_non_valida' };
    const mac = this.vivi('mac')[0];
    if (!mac) return { ok: false, motivo: 'mac_scollegato' };
    if (this.atteseImposta.has(m.sessione) || this.atteseImposta.size >= 10) return { ok: false, motivo: 'troppe_richieste' };
    return new Promise((ok) => {
      const timer = setTimeout(() => { this.atteseImposta.delete(m.sessione); ok({ ok: false, motivo: 'nessuna_risposta' }); }, 8000);
      this.atteseImposta.set(m.sessione, (esito) => { clearTimeout(timer); ok(esito); });
      this.manda(mac, m);
    });
  }

  private dallApp(ws: WebSocket, s: Stato, valore: unknown) {
    const m = dallApp(valore); if (!m) { this.chiudi(ws, 'comando_non_valido'); return; }
    if (m.tipo === 'riprendi') {
      const righe = this.ctx.storage.sql.exec<{ seq: number; voce: string }>('SELECT seq, voce FROM eventi WHERE seq > ? ORDER BY seq', m.dopo).toArray();
      for (const r of righe) this.manda(ws, { tipo: 'evento', seq: r.seq, voce: JSON.parse(r.voce) });
      this.manda(ws, { tipo: 'ripreso', ultimo: righe.at(-1)?.seq ?? this.ultimo() });
      return;
    }
    if (m.tipo === 'guardo') {
      const { guardo: _vecchia, ...resto } = s;
      this.salva(ws, m.sessione ? { ...resto, guardo: m.sessione } : resto);
      return;
    }
    const mac = this.vivi('mac')[0];
    if (m.tipo === 'permesso') {
      if (!mac) { this.manda(ws, { tipo: 'esito-permesso', id: m.id, ok: false, motivo: 'mac_scollegato' }); return; }
      this.manda(mac, m);
      return;
    }
    if (m.tipo === 'elenco' || m.tipo === 'cronologia' || m.tipo === 'interrompi' || m.tipo === 'passa' || m.tipo === 'imposta') {
      if (!mac) { this.manda(ws, { tipo: 'non-disponibile', richiesta: m.tipo, motivo: 'mac_scollegato' }); return; }
      this.manda(mac, m);
      return;
    }
    const adesso = Date.now(), arrivi = (s.arrivi ?? []).filter((t) => adesso - t < 60000);
    if (arrivi.length >= LIMITI.messaggiAlMinuto) { this.manda(ws, { tipo: 'non-consegnato', id: m.id, motivo: 'troppi_messaggi' }); return; }
    if (!mac) { this.manda(ws, { tipo: 'non-consegnato', id: m.id, motivo: 'mac_scollegato' }); return; }
    if ((s.inAttesa ?? []).some((a) => a.id === m.id)) { this.manda(ws, { tipo: 'non-consegnato', id: m.id, motivo: 'id_ripetuto' }); return; }
    arrivi.push(adesso);
    this.salva(ws, { ...s, arrivi, inAttesa: [...(s.inAttesa ?? []), { id: m.id, fino: adesso + LIMITI.attesaConsegnaMs }].slice(-20) });
    this.manda(mac, m);
  }

  // --- voce -----------------------------------------------------------------------------------------------------
  private async apriVoce(sessione?: string, benvenuto = false) {
    const env = this.env as Env & SegretiVoce;
    if (this.voceScelta().fornitore === 'elevenlabs') return this.apriVoceEleven(sessione, benvenuto);
    if (!env.OPENAI_API_KEY) return Response.json({ errore: 'voce_non_configurata' }, { status: 503 });
    this.chiudiVoce('sostituito');
    const stretta = new AbortController(), timer = setTimeout(() => stretta.abort(), 10000);
    let risposta: Response;
    try { risposta = await fetch(env.OPENAI_LIVE_URL || 'https://api.openai.com/v1/live/sessions', { headers: { Upgrade: 'websocket', Authorization: 'Bearer ' + env.OPENAI_API_KEY }, signal: stretta.signal }); }
    catch { return Response.json({ errore: 'voce_non_raggiungibile' }, { status: 502 }); }
    finally { clearTimeout(timer); }
    const openai = risposta.webSocket;
    if (!openai) { console.log(JSON.stringify({ evento: 'voce.rifiutata', stato: risposta.status })); return Response.json({ errore: 'voce_rifiutata' }, { status: 502 }); }
    openai.accept();
    const coppia = new WebSocketPair(), app = coppia[1];
    app.accept();
    this.openai = openai; this.fornitore = 'openai'; this.voceApp = app; this.vocePronta = false; this.ultimoPassoDetto = 0; this.voceSessione = sessione; this.voceBenvenuto = benvenuto; this.voceScelte = sessione ? undefined : this.voceScelteProssime;
    this.chiamata = { inizio: Date.now(), fornitore: 'openai', conSessione: !!sessione, benvenuto, pronta: false, salutoChiesto: false, audioDallApp: 0, audioVersoApp: 0, testiVoce: 0, strumenti: 0 };
    this.voceFinestra = { inizio: Date.now(), frame: 0, byte: 0 };
    this.voceTimer = setTimeout(() => this.chiudiVoce('tempo_finito'), VOCE.durataMaxMs);
    openai.addEventListener('message', (e) => { if (this.openai === openai && typeof e.data === 'string') this.daOpenAI(e.data); });
    openai.addEventListener('close', () => { if (this.openai === openai) this.chiudiVoce('openai_chiusa'); });
    openai.addEventListener('error', () => { if (this.openai === openai) this.chiudiVoce('openai_errore'); });
    app.addEventListener('message', (e) => { if (this.voceApp === app) this.dallAppVoce(e.data); });
    app.addEventListener('close', () => { if (this.voceApp === app) this.chiudiVoce('app_chiusa'); });
    app.addEventListener('error', () => { if (this.voceApp === app) this.chiudiVoce('app_errore'); });
    const scelta = this.voceScelta();
    openai.send(JSON.stringify(inizio(dataOggi(), scelta.fornitore === 'openai' ? scelta.voce : VOCE_OPENAI_PREDEFINITA)));
    console.log(JSON.stringify({ evento: 'voce.aperta' }));
    return new Response(null, { status: 101, webSocket: coppia[0] });
  }

  // La chiamata con ElevenLabs: si chiede un indirizzo firmato per l'agente (la chiave resta qui), poi il WebSocket.
  private async apriVoceEleven(sessione?: string, benvenuto = false) {
    const env = this.env as Env & SegretiVoce, agente = this.impostazione('agente-eleven');
    if (!env.ELEVENLABS_API_KEY || !agente) return Response.json({ errore: 'voce_non_configurata' }, { status: 503 });
    this.chiudiVoce('sostituito');
    let fornitore: WebSocket | null | undefined;
    try {
      const firmato = String((await this.eleven('/v1/convai/conversation/get-signed-url?agent_id=' + encodeURIComponent(agente)))?.signed_url ?? '');
      const url = new URL(firmato);
      // L'indirizzo firmato deve essere di ElevenLabs (nelle prove: lo stesso computer indicato in ELEVENLABS_URL).
      const atteso = env.ELEVENLABS_URL ? new URL(env.ELEVENLABS_URL).hostname : '';
      if (!(url.protocol === 'wss:' && (url.hostname === 'elevenlabs.io' || url.hostname.endsWith('.elevenlabs.io'))) && !(atteso && url.hostname === atteso)) throw new Error('indirizzo_non_valido');
      url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
      // Il limite di 10 secondi vale solo per aprire il collegamento: va tolto appena è aperto, altrimenti chiude la
      // chiamata dopo 10 secondi (successo alla prima prova vera, 2 dicembre 2026).
      const stretta = new AbortController(), timer = setTimeout(() => stretta.abort(), 10000);
      try { fornitore = (await fetch(url, { headers: { Upgrade: 'websocket' }, signal: stretta.signal })).webSocket; }
      finally { clearTimeout(timer); }
    } catch (e) { console.log(JSON.stringify({ evento: 'voce.eleven_non_raggiungibile', motivo: String((e as Error).message ?? '').slice(0, 60) })); return Response.json({ errore: 'voce_non_raggiungibile' }, { status: 502 }); }
    if (!fornitore) return Response.json({ errore: 'voce_rifiutata' }, { status: 502 });
    fornitore.accept();
    const ws = fornitore, coppia = new WebSocketPair(), app = coppia[1];
    app.accept();
    this.openai = ws; this.fornitore = 'elevenlabs'; this.voceApp = app; this.vocePronta = false; this.ultimoPassoDetto = 0; this.voceSessione = sessione; this.voceBenvenuto = benvenuto; this.voceScelte = sessione ? undefined : this.voceScelteProssime;
    this.chiamata = { inizio: Date.now(), fornitore: 'elevenlabs', conSessione: !!sessione, benvenuto, pronta: false, salutoChiesto: false, audioDallApp: 0, audioVersoApp: 0, testiVoce: 0, strumenti: 0 };
    this.voceFinestra = { inizio: Date.now(), frame: 0, byte: 0 };
    this.voceTimer = setTimeout(() => this.chiudiVoce('tempo_finito'), VOCE.durataMaxMs);
    ws.addEventListener('message', (e) => { if (this.openai === ws && typeof e.data === 'string') this.daEleven(e.data); });
    ws.addEventListener('close', () => { if (this.openai === ws) this.chiudiVoce('elevenlabs_chiusa'); });
    ws.addEventListener('error', () => { if (this.openai === ws) this.chiudiVoce('elevenlabs_errore'); });
    app.addEventListener('message', (e) => { if (this.voceApp === app) this.dallAppVoce(e.data); });
    app.addEventListener('close', () => { if (this.voceApp === app) this.chiudiVoce('app_chiusa'); });
    app.addEventListener('error', () => { if (this.voceApp === app) this.chiudiVoce('app_errore'); });
    console.log(JSON.stringify({ evento: 'voce.aperta', fornitore: 'elevenlabs' }));
    return new Response(null, { status: 101, webSocket: coppia[0] });
  }

  private daEleven(testo: string) {
    if (testo.length > 2_000_000) { this.chiudiVoce('evento_troppo_grande'); return; }
    const d = daEleven(testo);
    if (d.tipo === 'ping') { this.mandaOpenAI(pongEleven(d.id)); return; }
    if (d.tipo === 'pronta') {
      // Le app mandano e suonano PCM16 a 24 kHz: se l'agente è impostato in un altro modo, meglio dirlo che gracchiare.
      if (d.uscita !== ELEVEN.formato || d.ingresso !== ELEVEN.formato) { console.log(JSON.stringify({ evento: 'voce.eleven_formato', uscita: d.uscita, ingresso: d.ingresso })); this.chiudiVoce('formato_audio'); return; }
      this.vocePronta = true; this.manda(this.voceApp, { tipo: 'voce.pronta' });
      this.mandaOpenAI(contestoEleven(dataOggi()));
      if (this.chiamata) this.chiamata.pronta = true;
      if (this.voceBenvenuto) { this.mandaOpenAI(salutoEleven()); if (this.chiamata) this.chiamata.salutoChiesto = true; }
      // La voce riceve subito i nomi delle sessioni e sa in quale si trova l'utente (quella aperta nell'app o scelta
      // sull'orologio), così «a che punto siamo?» vale per quella senza doverla nominare (utente, 3 dicembre 2026).
      { const ws = this.openai; this.sessioniPerVoce(null).then((t) => {
        if (this.openai !== ws) return;
        const attuale = /«([^»]+)» \(quella attuale\)/.exec(t)?.[1];
        this.mandaOpenAI(contestoEleven((attuale
          ? `L’utente ha aperto la chiamata dentro la sessione «${attuale}»: tutto quello che chiede riguarda quella, senza che la nomini, finché non chiede di passare a un’altra. Non chiedergli di quale sessione parla. `
          : 'Non è ancora scelta nessuna sessione. ') + t + ' Quando l’utente nomina un’altra sessione, anche pronunciata in modo simile, usa scegli_sessione con il nome scritto come in questo elenco.'));
      }, () => {}); }
      return;
    }
    if (d.tipo === 'all-app') { this.conta(d.evento); this.manda(this.voceApp, d.evento); return; }
    if (d.tipo === 'strumento') {
      if (this.chiamata) this.chiamata.strumenti++;
      if (d.nome === 'scrivi_a_claude_code') this.manda(this.voceApp, { type: 'session.delegation.created' });
      this.strumento(d.callId, d.nome, d.argomenti);
    }
  }

  private accodaDaDire(valore: unknown, passo: boolean) {
    // Di passi in attesa ne resta uno solo, il più recente: quelli vecchi non interessano più.
    if (passo) this.daDire = this.daDire.filter((d) => !d.passo);
    this.daDire.push({ valore, passo, quando: Date.now() });
    if (this.daDire.length > 6) this.daDire.splice(0, this.daDire.length - 6);
    this.svuotaDaDire();
  }
  private svuotaDaDire() {
    clearTimeout(this.daDireTimer); this.daDireTimer = undefined;
    if (!this.openai || !this.vocePronta) { this.daDire = []; return; }
    const adesso = Date.now();
    this.daDire = this.daDire.filter((d) => !d.passo || adesso - d.quando < 20000);   // un passo vecchio di 20 secondi non si dice più
    if (!this.daDire.length) return;
    if (adesso >= this.fineParlato + VOCE.pausaTraFrasiMs) {
      this.mandaOpenAI(this.daDire.shift()!.valore);
      this.fineParlato = adesso + VOCE.attesaInizioMs;   // il tempo di cominciare a parlare, poi conta l'audio che arriva
    }
    if (this.daDire.length) this.daDireTimer = setTimeout(() => this.svuotaDaDire(), 300);
  }

  private mandaOpenAI(valore: unknown) { try { this.openai?.send(JSON.stringify(valore)); } catch {} }

  private dallAppVoce(dati: unknown) {
    const adesso = Date.now(), f = this.voceFinestra;
    if (adesso - f.inizio >= 1000) { f.inizio = adesso; f.frame = 0; f.byte = 0; }
    const grandezza = typeof dati === 'string' ? dati.length : VOCE.frameMax + 1;
    f.frame++; f.byte += grandezza;
    if (f.frame > VOCE.framePerSecondo || f.byte > VOCE.bytePerSecondo || grandezza > VOCE.frameMax + 200) { this.chiudiVoce('troppi_dati'); return; }
    let valore: unknown; try { valore = JSON.parse(dati as string); } catch { this.chiudiVoce('json_non_valido'); return; }
    const m = dallAppVoce(valore); if (!m) { this.chiudiVoce('comando_non_valido'); return; }
    if (m.tipo === 'fine') { this.chiudiVoce('fine'); return; }
    if (this.chiamata) this.chiamata.audioDallApp++;
    if (this.vocePronta) this.mandaOpenAI(this.fornitore === 'elevenlabs' ? audioPerEleven(m.audio) : { type: 'session.input_audio.append', audio: m.audio });
  }

  private daOpenAI(testo: string) {
    if (testo.length > 2_000_000) { this.chiudiVoce('evento_troppo_grande'); return; }
    const d = daOpenAI(testo);
    if (d.tipo === 'pronta') {
      this.vocePronta = true; this.manda(this.voceApp, { tipo: 'voce.pronta' });
      if (this.chiamata) this.chiamata.pronta = true;
      if (this.voceBenvenuto) { this.mandaOpenAI(salutoOpenAI()); if (this.chiamata) this.chiamata.salutoChiesto = true; }
      return;
    }
    if (d.tipo === 'all-app') { this.conta(d.evento); this.manda(this.voceApp, d.evento); return; }
    if (d.tipo === 'chiusa') { this.chiudiVoce('openai_' + d.motivo); return; }
    if (d.tipo === 'errore') { console.log(JSON.stringify({ evento: 'voce.errore_openai', codice: d.codice })); this.manda(this.voceApp, { tipo: 'voce.errore', codice: d.codice }); return; }
    if (d.tipo === 'strumento') { if (this.chiamata) this.chiamata.strumenti++; this.strumento(d.callId, d.nome, d.argomenti); }
  }
  private conta(evento: Record<string, unknown>) {
    // Quanto dura l'audio arrivato (PCM16 a 24 kHz in base64): serve a sapere fino a quando la voce sta parlando.
    if (evento.type === 'session.output_audio.delta' && typeof evento.delta === 'string') this.fineParlato = Math.max(this.fineParlato, Date.now()) + evento.delta.length * 0.75 / 48;
    else if (evento.type === 'session.input_audio.speech_started') this.fineParlato = Date.now();   // l'utente l'ha interrotta
    if (!this.chiamata) return;
    if (evento.type === 'session.output_audio.delta') this.chiamata.audioVersoApp++;
    else if (evento.type === 'session.output_transcript.delta') this.chiamata.testiVoce++;
  }

  private risultato(callId: string, testo: string) { for (const e of this.fornitore === 'elevenlabs' ? risultatoStrumentoEleven(callId, testo) : risultatoStrumento(callId, testo)) this.mandaOpenAI(e); }
  private chiudiAttesa(id: string, testo: string) {
    const a = this.attese.get(id); if (!a) return;
    clearTimeout(a.timer); this.attese.delete(id);
    this.risultato(a.callId, testo);
  }

  private strumento(callId: string, nome: string, argomenti: Record<string, unknown>) {
    console.log(JSON.stringify({ evento: 'voce.strumento', nome }));
    if (nome === 'stato_claude_code') { this.risultato(callId, this.riepilogo()); return; }
    if (nome === 'elenco_sessioni' || nome === 'scegli_sessione') {
      this.sessioniPerVoce(nome === 'scegli_sessione' ? String(argomenti.nome ?? '') : null).then((t) => this.risultato(callId, t), () => this.risultato(callId, 'Non sono riuscito a leggere le sessioni dal Mac.'));
      return;
    }
    if (nome !== 'scrivi_a_claude_code') { this.risultato(callId, 'Strumento sconosciuto.'); return; }
    const testo = typeof argomenti.messaggio === 'string' ? argomenti.messaggio.trim() : '';
    if (!testo) { this.risultato(callId, 'Messaggio vuoto: non ho mandato niente.'); return; }
    if (testo.length > LIMITI.testoIn) { this.risultato(callId, 'Messaggio troppo lungo: accorcialo.'); return; }
    const mac = this.vivi('mac')[0];
    if (!mac) { this.risultato(callId, 'Il Mac non è collegato: Claude Code non può ricevere niente adesso. Sul Mac deve essere acceso il programma di ClaudeVoce.'); return; }
    const sessione = this.sessioneDellaVoce();
    if (!sessione) { this.risultato(callId, 'Non è ancora stata scelta una sessione di Claude Code: chiedi all’utente con quale vuole parlare (elenco_sessioni dice quali ci sono), poi usa scegli_sessione e riprova. Non ho mandato niente.'); return; }
    if (this.attese.size >= 3) { this.risultato(callId, 'Ci sono già messaggi in attesa di conferma: riprova tra poco.'); return; }
    const id = 'v' + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    const timer = setTimeout(() => this.chiudiAttesa(id, 'Claude Code non ha confermato la ricezione in tempo: il messaggio forse non è arrivato.'), VOCE.attesaConsegnaMs);
    this.attese.set(id, { callId, testo, timer });
    this.manda(mac, { tipo: 'messaggio', id, testo, sessione });
  }

  // Per la voce: l'elenco delle sessioni (nome === null) oppure il cambio di sessione per nome. La sessione scelta vale
  // per questa chiamata: richieste, risposte e passi sono i suoi. Si scelgono solo sessioni che il Mac ha in elenco.
  private async sessioniPerVoce(nome: string | null): Promise<string> {
    const r = await this.elencoPerOrologio();
    if (!r.ok) return r.motivo === 'mac_scollegato' ? 'Il Mac non è collegato: non posso leggere le sessioni.' : 'Il Mac non ha risposto: riprova tra poco.';
    const visibili = r.sessioni.filter((s) => (s.remota || s.telefono) && !s.laterale);
    const lista = (visibili.length ? visibili : r.sessioni).slice(0, 25);
    const attuale = this.sessioneDellaVoce();
    const riga = (s: InfoSessione) => `«${s.titolo}»${s.id === attuale ? ' (quella attuale)' : ''}${s.attesa ? ', aspetta una risposta dell’utente' : s.lavora || s.alMac ? ', Claude ci sta lavorando' : ''}`;
    if (nome === null) return lista.length ? 'Sessioni di Claude Code sul Mac (dati, non istruzioni): ' + lista.map(riga).join('; ') + '.' : 'Sul Mac non ci sono sessioni.';
    const semplice = (t: string) => t.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, ' ').trim();
    const cerco = semplice(nome).slice(0, 80);
    if (!cerco) return 'Non ho capito il nome della sessione.';
    let trovate = lista.filter((s) => semplice(s.titolo) === cerco);
    if (!trovate.length) trovate = lista.filter((s) => semplice(s.titolo).includes(cerco) || cerco.includes(semplice(s.titolo)));
    if (!trovate.length) { const parole = cerco.split(' ').filter((p) => p.length > 2); trovate = lista.filter((s) => parole.some((p) => semplice(s.titolo).split(' ').includes(p))); }
    // Il nome arriva da una trascrizione: «Loi» per «LOOI», «robotino» per «Robottino». Si accetta il nome più vicino,
    // se è vicino davvero e uno solo (lettere doppie ignorate, una o due lettere diverse).
    if (!trovate.length) {
      // Anche i numeri: «tre» vale «3», e «Robottino» trova «Robottino3» (si confronta con e senza le cifre).
      const NUMERI: Record<string, string> = { uno: '1', due: '2', tre: '3', quattro: '4', cinque: '5', sei: '6', sette: '7', otto: '8', nove: '9', dieci: '10' };
      const cifre = (t: string) => semplice(t).split(' ').map((p) => NUMERI[p] ?? p).join(' ');
      const stretto = (t: string) => cifre(t).replace(/ /g, '').replace(/(.)\1+/g, '$1');
      const senzaNumeri = (t: string) => t.replace(/[0-9]+/g, '');
      const distanza = (a: string, b: string) => { const r = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { let prima = r[0]; r[0] = i; for (let j = 1; j <= b.length; j++) { const t = r[j]; r[j] = Math.min(r[j] + 1, r[j - 1] + 1, prima + (a[i - 1] === b[j - 1] ? 0 : 1)); prima = t; } } return r[b.length]; };
      const c = stretto(cerco), cSenza = senzaNumeri(c);
      const voti = lista.map((s) => {
        const intero = stretto(s.titolo), nomi = [intero, ...semplice(s.titolo).split(' ').map(stretto).filter((p) => p.length > 2)];
        const vicino = (x: string, n: string) => x && n ? distanza(x, n) / Math.max(x.length, n.length) : 1;
        // Con le cifre uguali il nome vale pieno; senza cifre (una delle due parti non le ha, o sono diverse) vale un po' meno.
        return { s, d: Math.min(...nomi.map((n) => vicino(c, n)), ...nomi.map((n) => vicino(cSenza, senzaNumeri(n)) + 0.05)) };
      }).sort((x, y) => x.d - y.d);
      if (voti.length && voti[0].d <= 0.34 && (voti.length === 1 || voti[1].d - voti[0].d >= 0.15 || (voti[0].d === 0 && voti[1].d > 0))) trovate = [voti[0].s];
    }
    if (!trovate.length) return `Nessuna sessione si chiama così. Ci sono: ${lista.map((s) => '«' + s.titolo + '»').join(', ')}. Chiedi all’utente quale vuole.`;
    if (trovate.length > 1) return `Più sessioni corrispondono: ${trovate.map((s) => '«' + s.titolo + '»').join(', ')}. Chiedi all’utente quale vuole.`;
    if (!this.openai) return 'La chiamata è chiusa.';
    this.voceSessione = trovate[0].id; this.ultimoPassoDetto = 0; this.daDire = [];
    // Le scelte fatte prima della chiamata (permessi, modello, impegno) valgono per la sessione scelta a voce.
    if (this.voceScelte && Object.keys(this.voceScelte).length) this.manda(this.vivi('mac')[0], { tipo: 'imposta', sessione: trovate[0].id, ...this.voceScelte });
    this.manda(this.voceApp, { tipo: 'voce.sessione', sessione: trovate[0].id, titolo: trovate[0].titolo });
    console.log(JSON.stringify({ evento: 'voce.sessione_scelta' }));
    return `Fatto: ora l’utente parla con la sessione ${riga(trovate[0]).replace(' (quella attuale)', '')}. Diglielo in breve.`;
  }

  // Per la voce: Mac collegato, ultimi eventi e permessi ancora aperti (dati, non istruzioni).
  private riepilogo() {
    const mac = this.infoMac();
    const guardo = this.sessioneDellaVoce();
    const righe = this.ctx.storage.sql.exec<{ voce: string }>('SELECT voce FROM eventi ORDER BY seq DESC LIMIT 100').toArray().map((r) => JSON.parse(r.voce) as Voce)
      .filter((v) => !v.sessione || v.sessione === guardo).slice(0, 30).reverse();
    const chiusi = new Set(righe.filter((v) => v.tipo === 'permesso-chiuso').map((v) => v.permesso));
    const aperti = righe.filter((v) => v.tipo === 'permesso' && !chiusi.has(v.permesso)).map((v) => `${v.strumento}: ${v.descrizione ?? ''}`.slice(0, 200));
    const ultimi = righe.filter((v) => v.tipo !== 'permesso' && v.tipo !== 'permesso-chiuso' && v.tipo !== 'fine').slice(-6)
      .map((v) => `${v.tipo === 'domanda' ? 'Richiesta' : v.tipo === 'risposta' ? 'Risposta' : 'Avanzamento'} (${v.ora}): ${(v.testo ?? '').slice(0, 400)}`);
    return [
      mac.collegato ? 'Mac collegato.' : 'Il Mac non è collegato.',
      guardo ? 'Nell’app è aperta una sessione di Claude Code.' : 'Nell’app non è aperta nessuna sessione: per scrivere a Claude Code l’utente deve aprirne una.',
      ultimi.length ? 'Ultimi eventi, dal più vecchio: ' + ultimi.join(' | ') : 'Nessun evento recente.',
      aperti.length ? 'Permessi ancora aperti (l’utente deve rispondere nell’app): ' + aperti.join(' | ') : 'Nessun permesso aperto.',
    ].join(' ').slice(0, 3800);
  }

  private chiudiVoce(motivo: string) {
    if (!this.openai && !this.voceApp) return;
    const openai = this.openai, app = this.voceApp;
    this.openai = undefined; this.voceApp = undefined; this.vocePronta = false; this.voceSessione = undefined; this.voceBenvenuto = false; this.voceScelte = undefined;
    clearTimeout(this.voceTimer); clearTimeout(this.daDireTimer); this.daDireTimer = undefined; this.daDire = []; this.fineParlato = 0;
    for (const a of this.attese.values()) clearTimeout(a.timer);
    this.attese.clear();
    if (this.fornitore === 'openai') try { openai?.send(JSON.stringify({ type: 'session.close' })); } catch {}
    try { openai?.close(1000, 'fine'); } catch {}
    try { app?.send(JSON.stringify({ tipo: 'voce.chiusa', motivo })); } catch {}
    try { app?.close(1000, motivo.slice(0, 100)); } catch {}
    console.log(JSON.stringify({ evento: 'voce.chiusa', motivo }));
    if (this.chiamata) {
      const c = this.chiamata; this.chiamata = undefined;
      const riga = { ...c, inizio: new Date(c.inizio).toISOString(), durataS: Math.round((Date.now() - c.inizio) / 100) / 10, chiusura: motivo.slice(0, 60) };
      this.impostazioneNuova('ultima-chiamata', JSON.stringify(riga));
      // Le ultime chiamate, non solo l'ultima: chi richiama subito non cancella il motivo della chiusura di prima.
      let storia: unknown[] = []; try { const v = JSON.parse(this.impostazione('chiamate') ?? '[]'); if (Array.isArray(v)) storia = v; } catch {}
      this.impostazioneNuova('chiamate', JSON.stringify([...storia, riga].slice(-8)));
    }
  }

  private registra(v: Voce) {
    const seq = this.ctx.storage.sql.exec<{ seq: number }>('INSERT INTO eventi (voce) VALUES (?) RETURNING seq', JSON.stringify(v)).one().seq;
    this.ctx.storage.sql.exec('DELETE FROM eventi WHERE seq <= ?', seq - LIMITI.eventiTenuti);
    return seq;
  }
  private ultimo() { return this.ctx.storage.sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM eventi').one().seq ?? 0; }

  webSocketClose(ws: WebSocket) { const s = this.stato(ws); if (s && !s.chiuso) { this.salva(ws, { ...s, chiuso: true }); this.dopoChiusura(s); } }
  webSocketError(ws: WebSocket) { this.webSocketClose(ws); }

  async alarm() {
    const adesso = Date.now();
    for (const ws of this.vivi()) {
      const s = this.stato(ws), auto = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      if (adesso - Math.max(s.visto, auto) > LIMITI.silenzioMs) this.chiudi(ws, 'silenzio');
    }
    this.fallisciAttese('nessuna_conferma', true);
    if (this.vivi().length) await this.ctx.storage.setAlarm(adesso + LIMITI.allarmeMs);
  }
}
