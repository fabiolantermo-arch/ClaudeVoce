// Prova del codice di rete vero dell'app (Collegamento.swift) sul Mac, contro un Worker (in locale o quello pubblicato)
// e il Claude finto. Chiave e archivio in una cartella temporanea: niente Portachiavi, niente file dell'utente.
// Si lancia con: node ios/prova-rete.mjs [--cloud]
import Foundation

var fallite = 0
func verifica(_ ok: Bool, _ frase: String) { print((ok ? "PASS " : "FAIL ") + frase); if !ok { fallite += 1 } }

@MainActor
func aspetta(_ secondi: Double, _ condizione: () -> Bool) async -> Bool {
    let fine = Date().addingTimeInterval(secondi)
    while Date() < fine { if condizione() { return true }; try? await Task.sleep(nanoseconds: 100_000_000) }
    return condizione()
}

@main
struct ProvaRete {
    @MainActor static func main() async {
        let args = CommandLine.arguments
        guard args.count >= 4 else { print("uso: prova-rete <file chiave> <cartella temporanea> <indirizzo /api/app>"); exit(2) }
        let chiave = ((try? String(contentsOfFile: args[1], encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        Collegamento.fonteChiave = { chiave }
        Collegamento.cartellaStorico = URL(fileURLWithPath: args[2])
        UserDefaults.standard.set(args[3], forKey: "indirizzo")
        defer { UserDefaults.standard.removeObject(forKey: "indirizzo") }
        let A = "0a0a0a0a-1111-4222-8333-444444444444"

        let c = Collegamento()
        c.avvia()
        verifica(await aspetta(15) { c.linea == .collegata }, "l’app si collega al servizio con la sua chiave")
        verifica(await aspetta(5) { c.archivio.mac.collegato }, "vede il Mac collegato (\(c.archivio.mac.cartella ?? "-"))")
        verifica(await aspetta(5) { c.archivio.elencoCaricato && c.archivio.sessioni.contains { $0.id == A } }, "riceve l’elenco delle sessioni")

        c.apri(A)
        verifica(await aspetta(5) { c.chatAperta?.caricata == true && (c.chatAperta?.storia.count ?? 0) == 4 }, "aprendo una sessione arriva la sua cronologia")

        c.manda("Ciao dalla prova dell’app")
        let id = c.chatAperta?.dopo.last?.id
        verifica(c.chatAperta?.dopo.last?.stato == .inViaggio, "il messaggio parte «in viaggio»")
        verifica(await aspetta(10) { c.chatAperta?.dopo.first(where: { $0.id == id })?.stato == .consegnato }, "diventa «consegnato» con la conferma del Mac")
        verifica(c.archivio.aperta == A, "la sessione resta la stessa voce dell’elenco")
        verifica(await aspetta(10) { c.chatAperta?.dopo.contains { $0.tipo == .risposta && $0.testo.contains("Ciao dalla prova") } == true }, "arriva la risposta di Claude")
        verifica(await aspetta(10) { c.chatAperta?.lavora == false }, "e l’app sa che Claude ha finito")

        c.manda("Chiedimi un permesso")
        verifica(await aspetta(10) { c.chatAperta?.dopo.last?.tipo == .permesso && c.chatAperta?.dopo.last?.stato == .aperto }, "compare la scheda del permesso")
        if let p = c.chatAperta?.dopo.last, p.tipo == .permesso {
            c.rispondi(permesso: String(p.id.dropFirst(2)), si: true)
            verifica(await aspetta(10) { c.chatAperta?.dopo.first(where: { $0.id == p.id })?.stato == .chiuso(true) }, "«Consenti» toccato nell’app arriva a Claude Code e torna «permesso dato»")
            verifica(await aspetta(10) { c.chatAperta?.dopo.contains { $0.tipo == .risposta && $0.testo.hasPrefix("Permesso ricevuto") } == true }, "Claude risponde dopo il permesso")
        }

        // Una sessione nuova: prende il suo id dal Mac
        c.chiudiSessione()
        if let cartella = c.archivio.cartelle.first {
            c.nuovaSessione(cartella: cartella)
            c.manda("Primo messaggio di una sessione nuova")
            verifica(await aspetta(10) { c.archivio.aperta.map(Protocollo.eUnaSessione) == true && c.chatAperta?.dopo.first?.stato == .consegnato }, "una sessione nuova parte sul Mac e prende il suo id")
        }

        let elementi = c.archivio.chat[A]?.elementi.count ?? 0
        c.ferma()
        let c2 = Collegamento()
        verifica(c2.archivio.chat[A]?.elementi.count == elementi && !c2.archivio.sessioni.isEmpty, "riaprendo l’app elenco e chat ci sono ancora")
        c2.avvia()
        verifica(await aspetta(15) { c2.linea == .collegata }, "si ricollega")
        try? await Task.sleep(nanoseconds: 1_500_000_000)
        verifica(c2.archivio.chat[A]?.elementi.count == elementi, "dopo la ricollegata nessun doppione")
        c2.ferma()
        print(fallite == 0 ? "Il codice di rete dell’app funziona." : "\(fallite) prove fallite")
        exit(fallite == 0 ? 0 : 1)
    }
}
