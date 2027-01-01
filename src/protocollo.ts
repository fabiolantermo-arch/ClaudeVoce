// Messaggi ammessi tra app, Worker e programma sul Mac (mac/agente.mjs). Si ricostruiscono solo i campi noti, con
// limiti di lunghezza: tutto il resto è rifiutato.
export const LIMITI = {
  testoIn: 4000,        // un messaggio dall'app
  testoOut: 8000,       // una risposta o un aggiornamento dal Mac
  campo: 4000,          // descrizione e anteprima di un permesso
  cartella: 300,        // percorso di un progetto
  titolo: 160,
  anteprima: 300,
  sessioni: 80,         // voci dell'elenco delle sessioni
  vociCronologia: 60,   // voci di una pagina di cronologia
  testoCronologia: 4000,
  frame: 64 * 1024,     // byte di un messaggio WebSocket
  framePerSecondo: 30,
  messaggiAlMinuto: 30,
  eventiTenuti: 300,
  attesaConsegnaMs: 15000,  // il Mac deve confermare un messaggio entro questo tempo (riprendere una sessione è lento)
  silenzioMs: 60000,        // senza ping per un minuto il collegamento è morto
  allarmeMs: 5000,
};
export const ID_MESSAGGIO = /^[A-Za-z0-9_-]{1,64}$/;
export const ID_PERMESSO = /^[a-km-z]{5}$/;
export const ID_SESSIONE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Modalità dei permessi che si scelgono dall'app, come nell'app Claude del Mac («ignora i permessi» compresa, chiesta
// dall'utente il 2 dicembre 2026: la sceglie solo lui, sessione per sessione), e forma del nome di un modello. Quali modelli esistono lo decide il Mac (mac/agente.mjs), che rifiuta gli altri.
export const MODI = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const;
export type Modo = typeof MODI[number];
const modo = (v: unknown) => MODI.includes(v as Modo) ? v as Modo : undefined;
const modello = (v: unknown) => typeof v === 'string' && (v === '' || /^claude-[a-z0-9-]{3,40}$/.test(v)) ? v : undefined;
export const IMPEGNI = ['low', 'medium', 'high', 'xhigh'] as const;
export type Impegno = typeof IMPEGNI[number] | '';
const impegno = (v: unknown) => v === '' || IMPEGNI.includes(v as typeof IMPEGNI[number]) ? v as Impegno : undefined;
export const TIPI_EVENTO = ['risposta', 'aggiornamento', 'permesso', 'permesso-chiuso', 'fine'] as const;
export type TipoEvento = typeof TIPI_EVENTO[number];
// «domanda» la crea solo il Worker (una richiesta detta a voce e consegnata al Mac): dal Mac non è ammessa.
export type Voce = {
  tipo: TipoEvento | 'domanda'; sessione?: string; origine?: 'voce'; testo?: string; permesso?: string; strumento?: string;
  descrizione?: string; anteprima?: string; scelta?: 'si' | 'no'; ora: string;
};

const stringa = (v: unknown, max: number) => typeof v === 'string' ? v.slice(0, max) : undefined;
const oggetto = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const sessione = (v: unknown) => typeof v === 'string' && ID_SESSIONE.test(v) ? v : undefined;
const ora = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined;
const intero = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : undefined;
// Un percorso assoluto, senza «..», senza caratteri di controllo.
export function cartellaValida(v: unknown) {
  if (typeof v !== 'string' || !v.startsWith('/') || v.length > LIMITI.cartella) return undefined;
  if (/[\u0000-\u001f]/.test(v) || v.split('/').includes('..')) return undefined;
  return v;
}

// Un evento che il Mac manda per l'app. null se non è valido.
export function voce(valore: unknown): Voce | null {
  const v = oggetto(valore); if (!v) return null;
  const tipo = v.tipo as TipoEvento; if (!TIPI_EVENTO.includes(tipo)) return null;
  const base = { ...(sessione(v.sessione) ? { sessione: v.sessione as string } : {}), ora: ora(v.ora) ?? new Date().toISOString() };
  if (tipo === 'risposta' || tipo === 'aggiornamento') {
    const testo = typeof v.testo === 'string' ? v.testo.trim() : '';
    if (!testo || testo.length > LIMITI.testoOut) return null;
    return { tipo, testo, ...base };
  }
  if (tipo === 'fine') {
    const testo = stringa(v.testo, LIMITI.campo)?.trim();
    return { tipo, ...(testo ? { testo } : {}), ...base };
  }
  const permesso = typeof v.permesso === 'string' ? v.permesso : ''; if (!ID_PERMESSO.test(permesso)) return null;
  if (tipo === 'permesso-chiuso') {
    if (v.scelta !== 'si' && v.scelta !== 'no') return null;
    return { tipo, permesso, scelta: v.scelta, ...base };
  }
  const strumento = stringa(v.strumento, 200); if (!strumento) return null;
  return { tipo, permesso, strumento, descrizione: stringa(v.descrizione, LIMITI.campo) ?? '', anteprima: stringa(v.anteprima, LIMITI.campo) ?? '', ...base };
}

export type DallApp =
  | { tipo: 'riprendi'; dopo: number }
  | { tipo: 'messaggio'; id: string; testo: string; sessione?: string; cartella?: string; modo?: Modo; modello?: string; impegno?: Impegno }
  | { tipo: 'permesso'; id: string; scelta: 'si' | 'no' }
  | { tipo: 'elenco' }
  | { tipo: 'cronologia'; sessione: string; prima?: number }
  | { tipo: 'interrompi'; sessione: string }
  | { tipo: 'passa'; sessione: string }      // «Continua sul Mac»: apri questa sessione nell'app Claude del Mac
  // Modalità dei permessi, modello e impegno di una sessione (almeno uno). modello o impegno '' = quello predefinito del Mac.
  | { tipo: 'imposta'; sessione: string; modo?: Modo; modello?: string; impegno?: Impegno }
  | { tipo: 'guardo'; sessione: string | null };
export function dallApp(valore: unknown): DallApp | null {
  const v = oggetto(valore); if (!v) return null;
  if (v.tipo === 'riprendi') return intero(v.dopo) !== undefined ? { tipo: 'riprendi', dopo: v.dopo as number } : null;
  if (v.tipo === 'elenco') return { tipo: 'elenco' };
  if (v.tipo === 'cronologia') {
    const s = sessione(v.sessione); if (!s) return null;
    if (v.prima === undefined) return { tipo: 'cronologia', sessione: s };
    const prima = intero(v.prima); return prima === undefined ? null : { tipo: 'cronologia', sessione: s, prima };
  }
  if (v.tipo === 'interrompi') { const s = sessione(v.sessione); return s ? { tipo: 'interrompi', sessione: s } : null; }
  if (v.tipo === 'passa') { const s = sessione(v.sessione); return s ? { tipo: 'passa', sessione: s } : null; }
  if (v.tipo === 'imposta') {
    const s = sessione(v.sessione), mo = modo(v.modo), me = modello(v.modello), im = impegno(v.impegno);
    if (!s || (v.modo !== undefined && !mo) || (v.modello !== undefined && me === undefined) || (v.impegno !== undefined && im === undefined) || (!mo && me === undefined && im === undefined)) return null;
    return { tipo: 'imposta', sessione: s, ...(mo ? { modo: mo } : {}), ...(me !== undefined ? { modello: me } : {}), ...(im !== undefined ? { impegno: im } : {}) };
  }
  if (v.tipo === 'guardo') {
    if (v.sessione === null) return { tipo: 'guardo', sessione: null };
    const s = sessione(v.sessione); return s ? { tipo: 'guardo', sessione: s } : null;
  }
  if (v.tipo === 'messaggio') {
    const id = typeof v.id === 'string' ? v.id : '', testo = typeof v.testo === 'string' ? v.testo.trim() : '';
    if (!ID_MESSAGGIO.test(id) || !testo || testo.length > LIMITI.testoIn) return null;
    // O una sessione esistente, o la cartella di una sessione nuova: una delle due, mai tutte e due.
    const s = sessione(v.sessione), c = cartellaValida(v.cartella);
    if ((s ? 1 : 0) + (c ? 1 : 0) !== 1 || (v.sessione !== undefined && !s) || (v.cartella !== undefined && !c)) return null;
    // Solo una sessione nuova può nascere con modalità e modello: per le altre c'è «imposta».
    const mo = modo(v.modo), me = modello(v.modello), im = impegno(v.impegno);
    if ((v.modo !== undefined && (!mo || s)) || (v.modello !== undefined && (!me || s)) || (v.impegno !== undefined && (!im || s))) return null;
    return { tipo: 'messaggio', id, testo, ...(s ? { sessione: s } : { cartella: c }), ...(mo ? { modo: mo } : {}), ...(me ? { modello: me } : {}), ...(im ? { impegno: im } : {}) };
  }
  if (v.tipo === 'permesso') {
    const id = typeof v.id === 'string' ? v.id.toLowerCase() : '';
    return ID_PERMESSO.test(id) && (v.scelta === 'si' || v.scelta === 'no') ? { tipo: 'permesso', id, scelta: v.scelta } : null;
  }
  return null;
}

// attiva: usata da poco o aperta dal programma sul Mac; telefono: nata dall'app; lavora: Claude sta lavorando;
// attesa: Claude aspetta l'utente (un permesso aperto); fissata, remota (Controllo remoto), laterale: come nell'app Claude;
// alMac: Claude sta lavorando a questa sessione nell'app Claude o nel terminale del Mac (non dal telefono).
// modo, modello: la modalità dei permessi e il modello ('' = predefinito del Mac) con cui il telefono la continua;
// daPassare: quello che il telefono ha scritto sul Mac non si vede ancora (serve «Continua sul Mac»).
export type InfoSessione = { id: string; titolo: string; cartella: string; ultimo: number; anteprima?: string; attiva: boolean; telefono: boolean; lavora: boolean; attesa: boolean; fissata: boolean; remota: boolean; laterale: boolean; alMac: boolean; passo?: string; modo: Modo; modello: string; impegno: Impegno; daPassare: boolean };
export type VoceCronologia = { ruolo: 'utente' | 'claude' | 'strumento'; testo: string; ora?: string };

function infoSessione(valore: unknown): InfoSessione | null {
  const v = oggetto(valore); if (!v) return null;
  const id = sessione(v.id), cartella = cartellaValida(v.cartella), ultimo = intero(v.ultimo);
  if (!id || !cartella || ultimo === undefined) return null;
  const anteprima = stringa(v.anteprima, LIMITI.anteprima)?.trim();
  return {
    id, titolo: stringa(v.titolo, LIMITI.titolo)?.trim() || 'Senza titolo', cartella, ultimo, ...(anteprima ? { anteprima } : {}),
    attiva: v.attiva === true, telefono: v.telefono === true, lavora: v.lavora === true, attesa: v.attesa === true,
    fissata: v.fissata === true, remota: v.remota === true, laterale: v.laterale === true, alMac: v.alMac === true,
    // passo: che cosa sta facendo Claude in quella sessione sul Mac (una riga), solo se alMac
    ...(v.alMac === true && stringa(v.passo, 200) ? { passo: stringa(v.passo, 200) } : {}),
    modo: modo(v.modo) ?? 'default', modello: modello(v.modello) ?? '', impegno: impegno(v.impegno) ?? '', daPassare: v.daPassare === true,
  };
}
function voceCronologia(valore: unknown): VoceCronologia | null {
  const v = oggetto(valore); if (!v) return null;
  if (v.ruolo !== 'utente' && v.ruolo !== 'claude' && v.ruolo !== 'strumento') return null;
  const testo = stringa(v.testo, LIMITI.testoCronologia)?.trim(); if (!testo) return null;
  const o = ora(v.ora);
  return { ruolo: v.ruolo, testo, ...(o ? { ora: o } : {}) };
}

export type DalMac =
  | { tipo: 'ciao'; cartella: string }
  | { tipo: 'evento'; id: number; voce: Voce }
  | { tipo: 'ricevuto'; id: string; sessione?: string; da?: string }
  | { tipo: 'rifiutato'; id: string; motivo: string }
  | { tipo: 'esito-permesso'; id: string; ok: boolean; motivo?: string }
  | { tipo: 'elenco'; sessioni: InfoSessione[] }
  | { tipo: 'cronologia'; sessione: string; voci: VoceCronologia[]; inizio: number; totale: number }
  // Esito di «passa»: se ok, la sessione è aperta nell'app Claude del Mac e da ora si chiama `a` (può essere la stessa).
  | { tipo: 'passata'; sessione: string; ok: boolean; motivo?: string; a?: string }
  // Esito di «imposta»: modo e modello sono quelli in vigore dopo la richiesta (se ok è false, quelli di prima).
  | { tipo: 'impostata'; sessione: string; modo: Modo; modello: string; impegno: Impegno; ok: boolean; motivo?: string };
export function dalMac(valore: unknown): DalMac | null {
  const v = oggetto(valore); if (!v) return null;
  if (v.tipo === 'ciao') return { tipo: 'ciao', cartella: stringa(v.cartella, 120) ?? '' };
  if (v.tipo === 'evento') {
    const evento = voce(v.voce);
    return Number.isSafeInteger(v.id) && (v.id as number) > 0 && evento ? { tipo: 'evento', id: v.id as number, voce: evento } : null;
  }
  if (v.tipo === 'elenco') {
    if (!Array.isArray(v.sessioni) || v.sessioni.length > LIMITI.sessioni) return null;
    const sessioni = v.sessioni.map(infoSessione); if (sessioni.some((s) => !s)) return null;
    return { tipo: 'elenco', sessioni: sessioni as InfoSessione[] };
  }
  if (v.tipo === 'cronologia') {
    const s = sessione(v.sessione), inizio = intero(v.inizio), totale = intero(v.totale);
    if (!s || inizio === undefined || totale === undefined || !Array.isArray(v.voci) || v.voci.length > LIMITI.vociCronologia) return null;
    const voci = v.voci.map(voceCronologia); if (voci.some((x) => !x)) return null;
    if (inizio + voci.length > totale) return null;
    return { tipo: 'cronologia', sessione: s, voci: voci as VoceCronologia[], inizio, totale };
  }
  if (v.tipo === 'passata') {
    const s = sessione(v.sessione), a = sessione(v.a), motivo = stringa(v.motivo, 200);
    if (!s || typeof v.ok !== 'boolean') return null;
    return { tipo: 'passata', sessione: s, ok: v.ok, ...(motivo ? { motivo } : {}), ...(v.ok && a ? { a } : {}) };
  }
  if (v.tipo === 'impostata') {
    const s = sessione(v.sessione), motivo = stringa(v.motivo, 200);
    if (!s || typeof v.ok !== 'boolean') return null;
    return { tipo: 'impostata', sessione: s, modo: modo(v.modo) ?? 'default', modello: modello(v.modello) ?? '', impegno: impegno(v.impegno) ?? '', ok: v.ok, ...(motivo ? { motivo } : {}) };
  }
  const id = typeof v.id === 'string' ? v.id : '';
  if (v.tipo === 'ricevuto') {
    if (!ID_MESSAGGIO.test(id)) return null;
    const s = sessione(v.sessione), da = sessione(v.da);
    return { tipo: 'ricevuto', id, ...(s ? { sessione: s } : {}), ...(s && da && da !== s ? { da } : {}) };
  }
  if (v.tipo === 'rifiutato') return ID_MESSAGGIO.test(id) ? { tipo: 'rifiutato', id, motivo: stringa(v.motivo, 200) ?? 'rifiutato' } : null;
  if (v.tipo === 'esito-permesso') return ID_PERMESSO.test(id) && typeof v.ok === 'boolean' ? { tipo: 'esito-permesso', id, ok: v.ok, motivo: stringa(v.motivo, 200) } : null;
  return null;
}
