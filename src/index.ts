// Worker «claudevoce»: il ponte tra il canale di Claude Code sul Mac e l'app ClaudeVoce sull'iPhone.
//   GET  /              → «ClaudeVoce» (per vedere che il servizio risponde)
//   WSS  /api/mac       → il canale sul Mac        (Authorization: Bearer MAC_TOKEN)
//   WSS  /api/app       → l'app                    (Authorization: Bearer APP_TOKEN)
//   WSS  /api/voce      → la chiamata vocale dell'app con gpt-live-1 (Authorization: Bearer APP_TOKEN; serve OPENAI_API_KEY)
//   GET  /api/stato     → Mac e app collegati?     (Authorization: Bearer APP_TOKEN)
//   GET/POST /api/voce/preferenze → le voci tra cui scegliere e quella scelta (Authorization: Bearer APP_TOKEN)
//   POST /api/voce/prepara → crea o aggiorna l'agente ElevenLabs «ClaudeVoce» (Authorization: Bearer APP_TOKEN)
// Per l'Apple Watch, che non tiene un collegamento sempre aperto (sempre con APP_TOKEN):
//   GET  /api/orologio/elenco                    → le sessioni del Mac
//   GET  /api/orologio/eventi?dopo=N&sessione=ID → gli eventi salvati dopo N
//   GET  /api/orologio/cronologia?sessione=ID    → le ultime voci della chat, accorciate
//   POST /api/orologio/permesso  {id, scelta}    → «Consenti» o «Nega»
//   POST /api/orologio/imposta   {sessione, modo?, modello?, impegno?} → modalità dei permessi, modello e impegno di una sessione
//   WSS  /api/voce?sessione=ID                   → la chiamata vocale, che scrive in quella sessione (saluta appena pronta; benvenuto=0 per non farlo)
// I due token non sono intercambiabili. I log riportano solo percorso, metodo ed esito.
export { Ponte } from './ponte';

type Segreti = { MAC_TOKEN?: string; APP_TOKEN?: string };

export async function autorizzato(request: Request, token?: string) {
  if (!token || token.length < 32) return false;
  const codifica = new TextEncoder();
  const [a, b] = await Promise.all([request.headers.get('authorization') ?? '', 'Bearer ' + token].map((s) => crypto.subtle.digest('SHA-256', codifica.encode(s))));
  return crypto.subtle.timingSafeEqual(a, b);
}

const risposta = (corpo: unknown, stato: number) => Response.json(corpo, { status: stato, headers: { 'Cache-Control': 'no-store' } });

export default {
  async fetch(request: Request, env: Env & Segreti): Promise<Response> {
    const url = new URL(request.url);
    const esito = (stato: number) => { console.log(JSON.stringify({ percorso: url.pathname, metodo: request.method, stato })); };
    if (url.pathname === '/' && request.method === 'GET') return new Response('ClaudeVoce\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const ponte = () => env.PONTE.getByName('principale');

    if (url.pathname === '/api/mac' || url.pathname === '/api/app' || url.pathname === '/api/voce') {
      const ruolo = url.pathname === '/api/mac' ? 'mac' : url.pathname === '/api/app' ? 'app' : 'voce';
      if (!(await autorizzato(request, ruolo === 'mac' ? env.MAC_TOKEN : env.APP_TOKEN))) { esito(401); return risposta({ errore: 'non_autorizzato' }, 401); }
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') { esito(426); return risposta({ errore: 'websocket_richiesto' }, 426); }
      const intestazioni = new Headers(request.headers);
      intestazioni.delete('authorization');
      intestazioni.set('x-claudevoce-ruolo', ruolo);
      intestazioni.delete('x-claudevoce-sessione');
      if (ruolo === 'voce' && url.searchParams.has('sessione')) intestazioni.set('x-claudevoce-sessione', url.searchParams.get('sessione') ?? '');
      intestazioni.delete('x-claudevoce-benvenuto');
      // Una chiamata partita dall'elenco (senza sessione) può portare permessi, modello e impegno scelti lì: valgono
      // per la sessione che poi si sceglie a voce. Li controlla il Ponte.
      intestazioni.delete('x-claudevoce-scelte');
      if (ruolo === 'voce') {
        const scelte: Record<string, string> = {};
        for (const k of ['modo', 'modello', 'impegno']) { const v = url.searchParams.get(k); if (v !== null && v.length <= 60) scelte[k] = v; }
        if (Object.keys(scelte).length) intestazioni.set('x-claudevoce-scelte', JSON.stringify(scelte));
      }
      // Il saluto all'inizio c'è sempre (telefono e orologio), a meno che la chiamata lo rifiuti con benvenuto=0.
      if (ruolo === 'voce') intestazioni.set('x-claudevoce-benvenuto', url.searchParams.get('benvenuto') === '0' ? '0' : '1');
      const r = await ponte().fetch(new Request(request, { headers: intestazioni }));
      esito(r.status);
      return r;
    }

    if (url.pathname === '/api/stato' && request.method === 'GET') {
      if (!(await autorizzato(request, env.APP_TOKEN))) { esito(401); return risposta({ errore: 'non_autorizzato' }, 401); }
      return risposta(await ponte().statoPonte(), 200);
    }

    // La voce scelta (telefono e orologio): GET per leggere catalogo e scelta, POST {fornitore, voce} per cambiarla.
    if (url.pathname === '/api/voce/preferenze' && (request.method === 'GET' || request.method === 'POST')) {
      if (!(await autorizzato(request, env.APP_TOKEN))) { esito(401); return risposta({ errore: 'non_autorizzato' }, 401); }
      if (request.method === 'GET') { esito(200); return risposta(await ponte().preferenzeVoce(), 200); }
      let corpo: unknown = null;
      try { const testo = await request.text(); if (testo.length <= 500) corpo = JSON.parse(testo); } catch {}
      const r = await ponte().scegliVoce(corpo);
      esito(r.ok ? 200 : 400); return risposta(r, r.ok ? 200 : 400);
    }

    // Prepara la voce di ElevenLabs: crea o aggiorna l'agente «ClaudeVoce» sull'account dell'utente. Solo su richiesta.
    if (url.pathname === '/api/voce/prepara' && request.method === 'POST') {
      if (!(await autorizzato(request, env.APP_TOKEN))) { esito(401); return risposta({ errore: 'non_autorizzato' }, 401); }
      const r = await ponte().preparaEleven();
      esito(r.ok ? 200 : 502); return risposta(r, r.ok ? 200 : 502);
    }

    if (url.pathname.startsWith('/api/orologio/')) {
      if (!(await autorizzato(request, env.APP_TOKEN))) { esito(401); return risposta({ errore: 'non_autorizzato' }, 401); }
      const cosa = url.pathname.slice('/api/orologio/'.length);
      if (cosa === 'elenco' && request.method === 'GET') { const r = await ponte().elencoPerOrologio(); esito(r.ok ? 200 : 503); return risposta(r, r.ok ? 200 : 503); }
      if (cosa === 'eventi' && request.method === 'GET') {
        const dopo = Number(url.searchParams.get('dopo') ?? '0'), sessione = url.searchParams.get('sessione') ?? undefined;
        if (!Number.isSafeInteger(dopo) || dopo < 0 || (sessione !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sessione))) { esito(400); return risposta({ errore: 'richiesta_non_valida' }, 400); }
        esito(200); return risposta(await ponte().eventiPerOrologio(dopo, sessione), 200);
      }
      if (cosa === 'cronologia' && request.method === 'GET') {
        const sessione = url.searchParams.get('sessione') ?? '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sessione)) { esito(400); return risposta({ errore: 'richiesta_non_valida' }, 400); }
        const r = await ponte().cronologiaPerOrologio(sessione);
        esito(r.ok ? 200 : 503); return risposta(r, r.ok ? 200 : 503);
      }
      if (cosa === 'permesso' && request.method === 'POST') {
        let corpo: unknown = null;
        try { const testo = await request.text(); if (testo.length <= 500) corpo = JSON.parse(testo); } catch {}
        const v = corpo && typeof corpo === 'object' ? corpo as Record<string, unknown> : {};
        const r = await ponte().permessoDaOrologio({ tipo: 'permesso', id: v.id, scelta: v.scelta });
        const stato = r.ok ? 200 : r.motivo === 'richiesta_non_valida' ? 400 : 503;
        esito(stato); return risposta(r, stato);
      }
      if (cosa === 'imposta' && request.method === 'POST') {
        let corpo: unknown = null;
        try { const testo = await request.text(); if (testo.length <= 500) corpo = JSON.parse(testo); } catch {}
        const v = corpo && typeof corpo === 'object' ? corpo as Record<string, unknown> : {};
        const r = await ponte().impostaDaOrologio({ tipo: 'imposta', sessione: v.sessione, ...(v.modo !== undefined ? { modo: v.modo } : {}), ...(v.modello !== undefined ? { modello: v.modello } : {}), ...(v.impegno !== undefined ? { impegno: v.impegno } : {}) });
        const stato = r.ok ? 200 : r.motivo === 'richiesta_non_valida' ? 400 : 503;
        esito(stato); return risposta(r, stato);
      }
    }

    esito(404);
    return risposta({ errore: 'non_trovato' }, 404);
  },
} satisfies ExportedHandler<Env & Segreti>;
