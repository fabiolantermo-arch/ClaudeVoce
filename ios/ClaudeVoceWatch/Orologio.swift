import Foundation
import Security
import WatchConnectivity

// ClaudeVoce sull'Apple Watch: il modello e la rete.
// Sull'orologio un collegamento sempre aperto (WebSocket) funziona solo mentre l'audio è attivo, quindi qui tutto
// passa da richieste semplici al Worker (/api/orologio/…): l'elenco delle sessioni, gli eventi e i permessi. Solo la
// chiamata vocale usa un WebSocket (VoceOrologio.swift). Il modello è lo stesso dell'iPhone (Archivio).
// La chiave dell'app arriva dall'iPhone (WatchConnectivity) e sta solo nel Portachiavi dell'orologio.

enum PortachiaviOrologio {
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "ClaudeVoce", kSecAttrAccount as String: "app-token"]
    static func leggi() -> String {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var risultato: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &risultato) == errSecSuccess, let dati = risultato as? Data else { return "" }
        return String(data: dati, encoding: .utf8) ?? ""
    }
    @discardableResult static func salva(_ chiave: String) -> Bool {
        let dati = Data(chiave.utf8)
        let stato = SecItemUpdate(query as CFDictionary, [kSecValueData as String: dati] as CFDictionary)
        if stato == errSecItemNotFound {
            var q = query; q[kSecValueData as String] = dati; q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
        }
        return stato == errSecSuccess
    }
}

@MainActor
final class Orologio: NSObject, ObservableObject {
    enum Linea: Equatable { case mancaChiave, carico, pronta, errore(String) }

    @Published private(set) var archivio = Archivio()
    @Published private(set) var linea: Linea = .carico
    @Published private(set) var inInvio: Set<String> = []          // permessi di cui si aspetta l'esito dal Mac
    @Published private(set) var impostando = false                 // cambio di modalità o modello in corso
    @Published private(set) var notaScelta = ""                    // perché l'ultimo cambio non è riuscito

    static let indirizzoPredefinito = "wss://claudevoce.livewatch-personal.workers.dev/api/app"
    private(set) var indirizzo: String
    private(set) var chiave: String
    private let rete: URLSession

    override init() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15; config.waitsForConnectivity = false
        rete = URLSession(configuration: config)
        indirizzo = UserDefaults.standard.string(forKey: "indirizzo") ?? Self.indirizzoPredefinito
        chiave = PortachiaviOrologio.leggi()
        #if DEBUG
        // Solo per le prove nel simulatore: una chiave di prova passata all'avvio vale soltanto verso questo computer.
        if let prova = UserDefaults.standard.string(forKey: "chiaveProva"), Self.locale(indirizzo) { chiave = prova }
        #endif
        super.init()
        linea = chiave.isEmpty ? .mancaChiave : .carico
        if WCSession.isSupported() { WCSession.default.delegate = self; WCSession.default.activate() }
    }

    private static func locale(_ indirizzo: String) -> Bool { let h = URL(string: indirizzo)?.host; return h == "127.0.0.1" || h == "localhost" }

    // …/api/app (wss) → l'indirizzo di base per le richieste (https). http solo verso questo computer, per le prove.
    var base: URL? { CatalogoVoci.base(daChat: indirizzo) }

    private func chiedi(_ percorso: String, corpo: [String: Any]? = nil) async -> (stato: Int, valore: [String: Any])? {
        guard !chiave.isEmpty, let base, let url = URL(string: base.absoluteString + "/api/orologio/" + percorso) else { return nil }
        var r = URLRequest(url: url)
        r.setValue("Bearer " + chiave, forHTTPHeaderField: "Authorization")
        if let corpo { r.httpMethod = "POST"; r.httpBody = try? JSONSerialization.data(withJSONObject: corpo); r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        guard let (dati, risposta) = try? await rete.data(for: r), let http = risposta as? HTTPURLResponse else { return nil }
        return (http.statusCode, (try? JSONSerialization.jsonObject(with: dati) as? [String: Any]) ?? [:])
    }

    // Un giro: gli eventi nuovi, poi l'elenco (che dice anche se Claude lavora davvero: niente rotelline rimaste accese).
    func aggiorna(conElenco: Bool = true) async {
        guard !chiave.isEmpty else { linea = .mancaChiave; return }
        guard let ev = await chiedi("eventi?dopo=\(archivio.ultimoSeq)") else { linea = .errore("Servizio non raggiungibile"); return }
        if ev.stato == 401 { linea = .errore("Chiave non accettata"); return }
        guard ev.stato == 200 else { linea = .errore("Servizio non disponibile (\(ev.stato))"); return }
        if let ultimo = ev.valore["ultimo"] as? Int, ultimo < archivio.ultimoSeq { archivio.applica(.ripreso(ultimo: ultimo)) }
        for e in ev.valore["eventi"] as? [[String: Any]] ?? [] { applica(["tipo": "evento", "seq": e["seq"], "voce": e["voce"]]) }
        if let mac = ev.valore["mac"] as? [String: Any] { applica(["tipo": "mac", "collegato": mac["collegato"], "cartella": mac["cartella"]]) }
        linea = .pronta
        guard conElenco, archivio.mac.collegato, let el = await chiedi("elenco"), el.stato == 200 else { return }
        applica(["tipo": "elenco", "sessioni": el.valore["sessioni"]])
    }

    // Le risposte del Worker hanno la stessa forma dei messaggi che riceve l'iPhone: si leggono con le stesse regole.
    private func applica(_ oggetto: [String: Any?]) {
        let pulito = oggetto.compactMapValues { $0 }.filter { !($0.value is NSNull) }
        guard JSONSerialization.isValidJSONObject(pulito), let dati = try? JSONSerialization.data(withJSONObject: pulito), let testo = String(data: dati, encoding: .utf8),
              let ingresso = Protocollo.leggi(testo) else { return }
        archivio.applica(ingresso)
    }

    // «Consenti» o «Nega»: vale l'esito del Mac. Se non arriva, la scheda lo dice (mai un sì finto).
    func rispondi(permesso: String, si: Bool) async {
        guard !inInvio.contains(permesso) else { return }
        inInvio.insert(permesso); defer { inInvio.remove(permesso) }
        let r = await chiedi("permesso", corpo: ["id": permesso, "scelta": si ? "si" : "no"])
        if let r, r.stato == 200, r.valore["ok"] as? Bool == true { archivio.sceltaInviata(permesso: permesso, si: si) }
        else { archivio.applica(.esitoPermesso(id: permesso, ok: false, motivo: (r?.valore["motivo"] as? String) ?? "nessuna_conferma")) }
        await aggiorna(conElenco: false)
    }

    // Le ultime voci della chat di una sessione, lette dal Mac (poche e accorciate dal servizio).
    func caricaChat(_ sessione: String) async {
        guard let r = await chiedi("cronologia?sessione=" + sessione), r.stato == 200, r.valore["ok"] as? Bool == true else { return }
        applica(["tipo": "cronologia", "sessione": sessione, "voci": r.valore["voci"], "inizio": r.valore["inizio"], "totale": r.valore["totale"]])
    }

    // Modalità dei permessi o modello di una sessione: vale l'esito del Mac, altrimenti resta com'era (e lo si dice).
    func imposta(sessione: String, modo: String? = nil, modello: String? = nil, impegno: String? = nil) async {
        guard !impostando, modo != nil || modello != nil || impegno != nil else { return }
        impostando = true; defer { impostando = false }
        var corpo: [String: Any] = ["sessione": sessione]
        if let modo { corpo["modo"] = modo }
        if let modello { corpo["modello"] = modello }
        if let impegno { corpo["impegno"] = impegno }
        let r = await chiedi("imposta", corpo: corpo)
        if let r, r.stato == 200, r.valore["ok"] as? Bool == true {
            notaScelta = ""
            applica(["tipo": "impostata", "sessione": sessione, "modo": r.valore["modo"], "modello": r.valore["modello"], "impegno": r.valore["impegno"], "ok": true])
        } else { notaScelta = "Non cambiato: " + Protocollo.spiega((r?.valore["motivo"] as? String) ?? "nessuna_risposta").lowercased() + "." }
    }

    // La chiave e l'indirizzo arrivati dall'iPhone.
    fileprivate func ricevuti(_ dati: [String: Any]) {
        if let i = dati["indirizzo"] as? String, i.hasPrefix("wss://"), i.hasSuffix("/api/app") { indirizzo = i; UserDefaults.standard.set(i, forKey: "indirizzo") }
        if let c = dati["chiave"] as? String, c.count >= 32, c != chiave, PortachiaviOrologio.salva(c) { chiave = c; archivio = Archivio(); linea = .carico; Task { await aggiorna() } }
    }

    // Chiede la chiave all'iPhone, se è raggiungibile (serve l'app ClaudeVoce aperta sul telefono).
    func chiediChiave() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated, WCSession.default.isReachable else { return }
        WCSession.default.sendMessage(["chiedo": "chiave"], replyHandler: { [weak self] risposta in Task { @MainActor in self?.ricevuti(risposta) } }, errorHandler: { _ in })
    }
}

extension Orologio: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        Task { @MainActor in if self.chiave.isEmpty { self.chiediChiave() } }
    }
    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        let chiave = userInfo["chiave"] as? String, indirizzo = userInfo["indirizzo"] as? String
        Task { @MainActor in self.ricevuti(["chiave": chiave as Any, "indirizzo": indirizzo as Any].compactMapValues { $0 as? String }) }
    }
    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in if self.chiave.isEmpty { self.chiediChiave() } }
    }
}
