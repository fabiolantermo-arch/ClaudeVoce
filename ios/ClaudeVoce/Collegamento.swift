import Foundation
import Security

// La chiave dell'app sta solo nel Portachiavi. Può arrivare in due modi: incollata nelle impostazioni, oppure come
// file «chiave-app» copiato dal Mac nella cartella Documenti dell'app (ios/installa.sh): al primo avvio viene
// spostata nel Portachiavi e il file viene cancellato.
enum Portachiavi {
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "ClaudeVoce", kSecAttrAccount as String: "app-token"]
    static func leggi() -> String {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var risultato: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &risultato) == errSecSuccess, let dati = risultato as? Data else { return "" }
        return String(decoding: dati, as: UTF8.self)
    }
    static func salva(_ chiave: String) -> Bool {
        let dati = Data(chiave.utf8)
        let stato = SecItemUpdate(query as CFDictionary, [kSecValueData as String: dati] as CFDictionary)
        if stato == errSecItemNotFound {
            var q = query; q[kSecValueData as String] = dati; q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
        }
        return stato == errSecSuccess
    }
    static func importaDaFile() -> Bool {
        guard let cartella = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return false }
        let file = cartella.appendingPathComponent("chiave-app")
        guard let testo = try? String(contentsOf: file, encoding: .utf8) else { return false }
        try? FileManager.default.removeItem(at: file)
        let chiave = testo.trimmingCharacters(in: .whitespacesAndNewlines)
        return chiave.count >= 32 && salva(chiave)
    }
}

@MainActor
final class Collegamento: ObservableObject {
    enum Linea: Equatable { case spenta, mancaChiave, collegando, collegata, errore(String) }

    @Published private(set) var archivio: Archivio
    @Published private(set) var linea: Linea = .spenta
    @Published var passando = false          // «Continua sul Mac» chiesto, esito non ancora arrivato
    @Published var impostando = false        // cambio di modalità o modello chiesto, esito non ancora arrivato
    private var giroImposta = 0
    private var giroPassa = 0                // per non confondere l'attesa di una richiesta con quella dopo
    @Published var indirizzo: String { didSet { UserDefaults.standard.set(indirizzo, forKey: "indirizzo") } }

    static let indirizzoPredefinito = "wss://claudevoce.livewatch-personal.workers.dev/api/app"
    // Per le prove sul Mac (ios/prova-rete.swift): chiave, cartella dell'archivio e indirizzo sostituibili.
    nonisolated(unsafe) static var fonteChiave: () -> String = Portachiavi.leggi
    nonisolated(unsafe) static var cartellaStorico: URL? = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    private var compito: URLSessionWebSocketTask?
    private var ping: Task<Void, Never>?
    private var attesa: UInt64 = 1
    private var attivo = false
    private var generazione = 0

    init() {
        indirizzo = UserDefaults.standard.string(forKey: "indirizzo") ?? Self.indirizzoPredefinito
        archivio = Self.caricaArchivio()
        archivio.collegamentoCaduto()
        archivio.aperta = nil       // all'avvio si parte sempre dall'elenco delle sessioni
        // L'app dell'Apple Watch riceve da qui la chiave e l'indirizzo del servizio (solo sull'iPhone: questo file si
        // compila anche sul Mac, per la prova della rete).
        #if os(iOS)
        let predefinito = Self.indirizzoPredefinito
        PonteOrologio.unico.dati = { (Portachiavi.leggi(), UserDefaults.standard.string(forKey: "indirizzo") ?? predefinito) }
        PonteOrologio.unico.avvia()
        #endif
        #if os(iOS)
        _ = Portachiavi.importaDaFile()
        #endif
    }

    var haChiave: Bool { !Self.fonteChiave().isEmpty }
    var pronto: Bool { linea == .collegata && archivio.mac.collegato }
    var chatAperta: Chat? { archivio.aperta.flatMap { archivio.chat[$0] } }

    func salvaChiave(_ chiave: String) -> Bool {
        let pulita = chiave.trimmingCharacters(in: .whitespacesAndNewlines)
        guard pulita.count >= 32, Portachiavi.salva(pulita) else { return false }
        riavvia()
        #if os(iOS)
        PonteOrologio.unico.manda()     // la chiave nuova va anche all'orologio
        #endif
        return true
    }

    func avvia() { attivo = true; if compito == nil { collega() } }
    func ferma() { attivo = false; chiudi() }
    func riavvia() { chiudi(); attesa = 1; if attivo { collega() } }

    // wss sempre; ws solo verso questo stesso computer (le prove in locale).
    static func indirizzoAmmesso(_ url: URL) -> Bool {
        url.scheme == "wss" || (url.scheme == "ws" && (url.host == "127.0.0.1" || url.host == "localhost"))
    }

    private func collega() {
        let chiave = Self.fonteChiave()
        guard !chiave.isEmpty else { linea = .mancaChiave; return }
        guard let url = URL(string: indirizzo), Self.indirizzoAmmesso(url) else { linea = .errore("Indirizzo non valido (deve iniziare con wss://)"); return }
        var richiesta = URLRequest(url: url)
        richiesta.setValue("Bearer " + chiave, forHTTPHeaderField: "Authorization")
        generazione += 1
        let mia = generazione
        let c = URLSession.shared.webSocketTask(with: richiesta)
        c.maximumMessageSize = 1 << 20
        compito = c
        linea = .collegando
        c.resume()
        ricevi(c, generazione: mia)
        ping = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                guard let self, self.generazione == mia else { return }
                self.compito?.send(.string("ping")) { _ in }
            }
        }
    }

    private func ricevi(_ c: URLSessionWebSocketTask, generazione mia: Int) {
        c.receive { [weak self] risultato in
            Task { @MainActor in
                guard let self, self.generazione == mia else { return }
                switch risultato {
                case .success(.string(let testo)):
                    self.gestisci(testo)
                    self.ricevi(c, generazione: mia)
                case .success:
                    self.ricevi(c, generazione: mia)
                case .failure:
                    self.caduto(motivo: c.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? "", http: (c.response as? HTTPURLResponse)?.statusCode)
                }
            }
        }
    }

    private func invia(_ testo: String) { compito?.send(.string(testo)) { _ in } }

    private func gestisci(_ testo: String) {
        guard let ingresso = Protocollo.leggi(testo) else { return }
        let primaMac = archivio.mac.collegato
        archivio.applica(ingresso)
        switch ingresso {
        case .collegato:
            linea = .collegata
            attesa = 1
            invia(Protocollo.riprendi(dopo: archivio.ultimoSeq))
            richiediTutto()
        case .mac(let m) where m.collegato && !primaMac:
            richiediTutto()
        case .passata(_, let ok, _, _):
            passando = false
            if ok { aggiornaElenco() }
        case .nonDisponibile(let richiesta, _) where richiesta == "passa":
            passando = false
        case .impostata:
            impostando = false
        default: break
        }
        salvaArchivio()
    }

    // Appena il Mac c'è: l'elenco, e la sessione aperta sullo schermo (la voce scrive lì).
    private func richiediTutto() {
        guard archivio.mac.collegato else { return }
        invia(Protocollo.elenco)
        if let a = archivio.aperta, Protocollo.eUnaSessione(a) {
            invia(Protocollo.guardo(sessione: a))
            invia(Protocollo.cronologia(sessione: a))
        }
    }

    private func caduto(motivo: String, http: Int?) {
        chiudi()
        archivio.collegamentoCaduto()
        salvaArchivio()
        if http == 401 { linea = .errore("Chiave non accettata dal servizio: controllala nelle impostazioni"); return }
        if motivo == "sostituito" { linea = .errore("L’app si è collegata da un altro posto"); return }
        linea = .errore("Collegamento perso: riprovo…")
        guard attivo else { return }
        let ritardo = attesa
        attesa = min(attesa * 2, 30)
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: ritardo * 1_000_000_000)
            guard let self, self.attivo, self.compito == nil else { return }
            self.collega()
        }
    }

    private func chiudi() {
        generazione += 1
        ping?.cancel(); ping = nil
        compito?.cancel(with: .normalClosure, reason: nil); compito = nil
        if linea == .collegata || linea == .collegando { linea = .spenta }
    }

    // --- sessioni --------------------------------------------------------------------------------------------------
    func aggiornaElenco() { if pronto { invia(Protocollo.elenco) } }

    // Mentre Claude lavora alla sessione sul Mac, l'app rilegge elenco e ultima pagina della cronologia: così si vede
    // in diretta quello che fa (come lo «specchio» di Handsfree), senza scriverci.
    func seguiDalMac() {
        guard pronto, let a = archivio.aperta, Protocollo.eUnaSessione(a) else { return }
        invia(Protocollo.elenco)
        invia(Protocollo.cronologia(sessione: a))
    }

    func apri(_ sessione: String) {
        archivio.aperta = sessione
        if pronto && Protocollo.eUnaSessione(sessione) {
            invia(Protocollo.guardo(sessione: sessione))
            invia(Protocollo.cronologia(sessione: sessione))
        }
        salvaArchivio()
    }

    func chiudiSessione() {
        if let a = archivio.aperta, !Protocollo.eUnaSessione(a), archivio.chat[a]?.dopo.isEmpty ?? true { archivio.chat[a] = nil }
        archivio.aperta = nil
        if linea == .collegata { invia(Protocollo.guardo(sessione: nil)) }
        salvaArchivio()
    }

    func caricaPrecedenti() {
        guard pronto, let a = archivio.aperta, Protocollo.eUnaSessione(a), let c = archivio.chat[a], c.altrePrima else { return }
        invia(Protocollo.cronologia(sessione: a, prima: c.inizio))
    }

    func nuovaSessione(cartella: String) {
        archivio.nuovaSessione(cartella: cartella, chiave: "nuova-" + UUID().uuidString.lowercased())
        if linea == .collegata { invia(Protocollo.guardo(sessione: nil)) }
        salvaArchivio()
    }

    // Manda un messaggio nella sessione aperta: resta «in viaggio» finché il Mac non conferma.
    func manda(_ testo: String) {
        let pulito = testo.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !pulito.isEmpty, pulito.count <= 4000, let chiave = archivio.aperta else { return }
        let id = "m" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16).lowercased()
        let cartella = archivio.chat[chiave]?.cartella
        archivio.domanda(id: id, testo: pulito, in: chiave)
        let messaggio = Protocollo.eUnaSessione(chiave) ? Protocollo.messaggio(id: id, testo: pulito, sessione: chiave)
            : cartella.map { Protocollo.messaggio(id: id, testo: pulito, cartella: $0, modo: archivio.chat[chiave]?.modo, modello: archivio.chat[chiave]?.modello ?? Scelte.modelloBase, impegno: archivio.chat[chiave]?.impegno ?? Scelte.impegnoBase) }
        if linea == .collegata, let c = compito, let messaggio {
            c.send(.string(messaggio)) { [weak self] errore in
                guard errore != nil else { return }
                Task { @MainActor in self?.archivio.applica(.nonConsegnato(id: id, motivo: "collegamento_caduto")) }
            }
        } else {
            archivio.applica(.nonConsegnato(id: id, motivo: "collegamento_caduto"))
        }
        salvaArchivio()
    }

    func rispondi(permesso: String, si: Bool) {
        guard linea == .collegata else { return }
        archivio.sceltaInviata(permesso: permesso, si: si)
        invia(Protocollo.permesso(id: permesso, si: si))
        salvaArchivio()
    }

    func interrompi() {
        guard pronto, let a = archivio.aperta, Protocollo.eUnaSessione(a) else { return }
        invia(Protocollo.interrompi(sessione: a))
    }

    // «Continua sul Mac»: chiede al Mac di aprire questa sessione nell'app Claude. L'esito arriva come avviso in chat.
    func continuaSulMac() {
        guard pronto, !passando, let a = archivio.aperta, Protocollo.eUnaSessione(a) else { return }
        passando = true
        giroPassa += 1
        let mio = giroPassa
        invia(Protocollo.passa(sessione: a))
        // Se il Mac non risponde entro 20 secondi, la chat lo dice e il tasto torna disponibile (mai restare nel dubbio).
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 20_000_000_000)
            guard let self, self.passando, self.giroPassa == mio else { return }
            self.passando = false
            self.archivio.applica(.passata(sessione: a, ok: false, motivo: "nessuna_conferma", a: nil))
            self.salvaArchivio()
        }
    }

    // La modalità dei permessi e il modello della sessione aperta (per una sessione nuova: quelli con cui nascerà).
    var sceltaAperta: (modo: String, modello: String, impegno: String) {
        guard let a = archivio.aperta else { return (Scelte.modoBase, "", "") }
        let pieno = { (m: String?, base: String) in (m ?? "").isEmpty ? base : m! }
        if Protocollo.eUnaSessione(a) { let i = archivio.info(a); return (pieno(i?.modo, Scelte.modoBase), pieno(i?.modello, Scelte.modelloBase), pieno(i?.impegno, Scelte.impegnoBase)) }
        return (archivio.chat[a]?.modo ?? Scelte.modoBase, pieno(archivio.chat[a]?.modello, Scelte.modelloBase), pieno(archivio.chat[a]?.impegno, Scelte.impegnoBase))
    }
    // Cambia modalità o modello: per una sessione che esiste lo decide il Mac (l'esito arriva da lui); una sessione
    // nuova li porta con il primo messaggio.
    func imposta(modo: String? = nil, modello: String? = nil, impegno: String? = nil) {
        guard let a = archivio.aperta, modo != nil || modello != nil || impegno != nil else { return }
        guard Protocollo.eUnaSessione(a) else {
            if let modo { archivio.chat[a]?.modo = modo }
            if let modello { archivio.chat[a]?.modello = modello }
            if let impegno { archivio.chat[a]?.impegno = impegno }
            salvaArchivio(); return
        }
        guard pronto, !impostando else { return }
        let ora = sceltaAperta
        impostando = true
        giroImposta += 1
        let mio = giroImposta
        invia(Protocollo.imposta(sessione: a, modo: modo, modello: modello, impegno: impegno))
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 10_000_000_000)
            guard let self, self.impostando, self.giroImposta == mio else { return }
            self.impostando = false
            self.archivio.applica(.impostata(sessione: a, modo: ora.modo, modello: ora.modello, impegno: ora.impegno, ok: false, motivo: "nessuna_conferma"))
            self.salvaArchivio()
        }
    }

    func cancellaStorico() { archivio = Archivio(mac: archivio.mac, ultimoSeq: archivio.ultimoSeq); salvaArchivio(); aggiornaElenco() }

    // L'archivio resta sul telefono, protetto finché l'iPhone è bloccato.
    private static var fileArchivio: URL? { cartellaStorico?.appendingPathComponent("archivio.json") }
    private static func caricaArchivio() -> Archivio {
        if let vecchio = cartellaStorico?.appendingPathComponent("storico.json") { try? FileManager.default.removeItem(at: vecchio) }
        guard let f = fileArchivio, let dati = try? Data(contentsOf: f), let a = try? JSONDecoder().decode(Archivio.self, from: dati) else { return Archivio() }
        return a
    }
    private func salvaArchivio() {
        guard let f = Self.fileArchivio, let dati = try? JSONEncoder().encode(archivio) else { return }
        try? FileManager.default.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? dati.write(to: f, options: [.atomic, .completeFileProtection])
    }
}
