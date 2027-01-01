// Le voci tra cui scegliere, per fornitore: solo nomi e identificativi (lo stesso catalogo italiano usato dagli altri
// agenti dell'utente). La voce scelta vale per il telefono e per l'orologio: sta nel Ponte, non nelle app.
// Di base: Sami di ElevenLabs (utente, 2 dicembre 2026). L'alternativa è gpt-live-1 di OpenAI, di base con Marin.
export const VOCI = {
  elevenlabs: [
    { id: 'kAzI34nYjizE0zON6rXv', nome: 'Sami' },
    { id: 'cjVigY5qzO86Huf0OWal', nome: 'Eric' },
    { id: 'G0q9AYE8QsarSbMtaIEu', nome: 'Elettra' },
    { id: 'RZ9oBlQ97k7Ug7uU1Ij0', nome: 'Giulia Pro' },
    { id: 'uC9VI5XrTxXRNlCzGSKR', nome: 'Giulia' },
    { id: 'rBvFGN2xzwk9odGDuw0q', nome: 'Mia' },
    { id: 'exATa44ZUcsstQSIV2RM', nome: 'Stella' },
    { id: 'fQmr8dTaOQq116mo2X7F', nome: 'Samanta' },
    { id: 'CiwzbDpaN3pQXjTgx3ML', nome: 'Aida' },
    { id: 'PSp7S6ST9fDNXDwEzX0m', nome: 'Alessandro' },
    { id: 'Dzlw1nIlAqiOOW6J7qo1', nome: 'Chiara' },
    { id: 'gfKKsLN1k0oYYN9n2dXX', nome: 'Violetta' },
    { id: 'MTgv1KRJpUnc34UMGTHK', nome: 'Matteo' },
    { id: 'DTGwzA4YLrWB1FAT6Uas', nome: 'Lorenzo' },
    { id: 'QITiGyM4owEZrBEf0QV8', nome: 'Ginevra' },
    { id: '8KInRSd4DtD5L5gK7itu', nome: 'Giusy' },
  ],
  openai: [
    { id: 'marin', nome: 'Marin' },
    { id: 'cedar', nome: 'Cedar' },
  ],
} as const;

export type Fornitore = keyof typeof VOCI;
export type SceltaVoce = { fornitore: Fornitore; voce: string };
export const VOCE_PREDEFINITA: SceltaVoce = { fornitore: 'elevenlabs', voce: VOCI.elevenlabs[0].id };
export const VOCE_OPENAI_PREDEFINITA = VOCI.openai[0].id;

// Una scelta arrivata da fuori: valida solo se fornitore e voce sono nel catalogo. null = da rifiutare.
export function sceltaVoce(valore: unknown): SceltaVoce | null {
  if (!valore || typeof valore !== 'object' || Array.isArray(valore)) return null;
  const v = valore as Record<string, unknown>;
  if (v.fornitore !== 'elevenlabs' && v.fornitore !== 'openai') return null;
  const voce = VOCI[v.fornitore].find((x) => x.id === v.voce);
  return voce ? { fornitore: v.fornitore, voce: voce.id } : null;
}
export const nomeVoce = (s: SceltaVoce) => (VOCI[s.fornitore] as readonly { id: string; nome: string }[]).find((x) => x.id === s.voce)?.nome ?? s.voce;
