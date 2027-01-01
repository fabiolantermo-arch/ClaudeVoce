import Foundation

// Il cuore dell'app, senza interfaccia e senza rete (si prova sul Mac con ios/prove.mjs): cosa arriva dal Worker,
// cosa si manda, e come cambiano elenco delle sessioni e chat. Solo i campi noti del protocollo (docs/architecture.md).

enum Ingresso: Equatable {
    case collegato(mac: StatoMac)
    case mac(StatoMac)
    case evento(seq: Int, voce: VoceRemota)
    case consegnato(id: String, sessione: String?)
    case nonConsegnato(id: String, motivo: String)
    case esitoPermesso(id: String, ok: Bool, motivo: String?)
    case ripreso(ultimo: Int)
    case elenco([InfoSessione])
    case cronologia(sessione: String, voci: [VoceCronologia], inizio: Int, totale: Int)
    case spostata(da: String, a: String)
    case nonDisponibile(richiesta: String, motivo: String)
    case passata(sessione: String, ok: Bool, motivo: String, a: String?)   // esito di «Continua sul Mac»
    case impostata(sessione: String, modo: String, modello: String, impegno: String, ok: Bool, motivo: String)   // esito del cambio di modalità, modello o impegno
}

struct StatoMac: Equatable, Codable {
    var collegato: Bool
    var cartella: String?        // il nome del Mac
}

struct VoceRemota: Equatable, Codable {
    var tipo: String
    var sessione: String? = nil
    var testo: String? = nil
    var permesso: String? = nil
    var strumento: String? = nil
    var descrizione: String? = nil
    var anteprima: String? = nil
    var scelta: String? = nil
    var ora: String? = nil
    var origine: String? = nil
}

// Una sessione di Claude Code sul Mac, come la mostra l'elenco.
struct InfoSessione: Equatable, Codable, Identifiable {
    var id: String
    var titolo: String
    var cartella: String
    var ultimo: Double           // millisecondi
    var attiva = false           // usata da poco, o accesa dal programma del Mac
    var telefono = false         // nata dall'app
    var lavora = false           // Claude sta lavorando
    var attesa = false           // Claude aspetta l'utente (un permesso)
    var fissata = false          // fissata nell'app Claude sul Mac
    var remota = false           // collegata al Controllo remoto (come nell'elenco dell'app Claude)
    var laterale = false         // chat laterale
    var alMac = false            // Claude ci sta lavorando sul Mac (app Claude o terminale), non dal telefono
    var passo: String? = nil     // che cosa sta facendo sul Mac in questo momento (una riga), se alMac
    var modo = "default"         // la modalità dei permessi con cui si continua da qui
    var modello = ""             // il modello («» = quello predefinito del Mac)
    var impegno = ""             // quanto ragiona il modello: low, medium, high («» = predefinito)
    var daPassare = false        // quello scritto da qui sul Mac non si vede ancora: serve «Continua sul Mac»
    var data: Date { Date(timeIntervalSince1970: ultimo / 1000) }
    var progetto: String { (cartella as NSString).lastPathComponent }

    init(id: String, titolo: String, cartella: String, ultimo: Double, attiva: Bool = false, telefono: Bool = false, lavora: Bool = false,
         attesa: Bool = false, fissata: Bool = false, remota: Bool = false, laterale: Bool = false, alMac: Bool = false, passo: String? = nil,
         modo: String = "default", modello: String = "", impegno: String = "", daPassare: Bool = false) {
        self.id = id; self.titolo = titolo; self.cartella = cartella; self.ultimo = ultimo; self.attiva = attiva; self.telefono = telefono
        self.lavora = lavora; self.attesa = attesa; self.fissata = fissata; self.remota = remota; self.laterale = laterale; self.alMac = alMac; self.passo = passo
        self.modo = modo; self.modello = modello; self.impegno = impegno; self.daPassare = daPassare
    }
    // Un archivio salvato da una versione precedente non ha gli ultimi campi: valgono falso.
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        func b(_ k: CodingKeys) -> Bool { (try? c.decodeIfPresent(Bool.self, forKey: k)) ?? false }
        self.init(id: try c.decode(String.self, forKey: .id), titolo: try c.decode(String.self, forKey: .titolo),
                  cartella: try c.decode(String.self, forKey: .cartella), ultimo: try c.decode(Double.self, forKey: .ultimo),
                  attiva: b(.attiva), telefono: b(.telefono), lavora: b(.lavora), attesa: b(.attesa),
                  fissata: b(.fissata), remota: b(.remota), laterale: b(.laterale), alMac: b(.alMac), passo: try? c.decodeIfPresent(String.self, forKey: .passo),
                  modo: ((try? c.decodeIfPresent(String.self, forKey: .modo)) ?? nil) ?? "default", modello: ((try? c.decodeIfPresent(String.self, forKey: .modello)) ?? nil) ?? "",
                  impegno: ((try? c.decodeIfPresent(String.self, forKey: .impegno)) ?? nil) ?? "", daPassare: b(.daPassare))
    }
}

// Quali sessioni mostra l'elenco. «Come l'app Claude»: quelle collegate al Controllo remoto (l'elenco dell'app Claude
// sull'iPhone). Le sessioni nate dal telefono ci sono sempre. Se il Mac non sa dire nulla (nessuna sessione fissata né
// remota: manca l'app Claude sul Mac), si mostrano tutte.
enum Filtro: String, CaseIterable, Identifiable {
    case remote, fissate, tutte
    var id: String { rawValue }
    var nome: String {
        switch self {
        case .remote: return "Come l’app Claude"
        case .fissate: return "Solo le fissate"
        case .tutte: return "Tutte, anche le laterali"
        }
    }
    func applica(_ sessioni: [InfoSessione]) -> [InfoSessione] {
        if self == .tutte || !sessioni.contains(where: { $0.remota || $0.fissata }) { return sessioni }
        return sessioni.filter { $0.telefono || (self == .remote ? $0.remota : $0.fissata) }
    }
}

struct VoceCronologia: Equatable, Codable {
    var ruolo: String            // utente, claude, strumento
    var testo: String
}
// Le modalità dei permessi e i modelli che si scelgono dall'app, come nell'app Claude del Mac. Quali valgono davvero lo
// decide il Mac, che rifiuta gli altri. «Ignora i permessi» si attiva solo dopo una conferma.
struct OpzioneScelta: Identifiable, Equatable {
    var id: String
    var nome: String
    var breve: String
    var icona: String
    var nota: String
}
enum Scelte {
    static let modi = [
        OpzioneScelta(id: "default", nome: "Chiedi i permessi", breve: "Chiedi", icona: "hand.raised", nota: "Chiede prima di modificare file o eseguire comandi"),
        OpzioneScelta(id: "acceptEdits", nome: "Accetta le modifiche", breve: "Modifiche", icona: "pencil", nota: "Modifica i file senza chiedere"),
        OpzioneScelta(id: "plan", nome: "Pianifica", breve: "Piano", icona: "list.bullet.clipboard", nota: "Propone un piano, senza modificare niente"),
        OpzioneScelta(id: "auto", nome: "Automatica", breve: "Auto", icona: "bolt", nota: "Decide da solo quando chiedere"),
        OpzioneScelta(id: "bypassPermissions", nome: "Ignora i permessi", breve: "Ignora", icona: "exclamationmark.shield", nota: "Fa tutto senza chiedere mai"),
    ]
    static let modelli = [
        OpzioneScelta(id: "claude-fable-5-2", nome: "Fable 5.2", breve: "Fable 5.2", icona: "cpu", nota: ""),
        OpzioneScelta(id: "claude-opus-5-5", nome: "Opus 5.5", breve: "Opus 5.5", icona: "cpu", nota: ""),
        OpzioneScelta(id: "claude-sonnet-5-5", nome: "Sonnet 5.5", breve: "Sonnet 5.5", icona: "cpu", nota: ""),
        OpzioneScelta(id: "claude-haiku-5-5", nome: "Haiku 5.5", breve: "Haiku 5.5", icona: "cpu", nota: ""),
    ]
    static let impegni = [
        OpzioneScelta(id: "low", nome: "Basso", breve: "Basso", icona: "gauge.with.dots.needle.0percent", nota: ""),
        OpzioneScelta(id: "medium", nome: "Medio", breve: "Medio", icona: "gauge.with.dots.needle.50percent", nota: ""),
        OpzioneScelta(id: "high", nome: "Alto", breve: "Alto", icona: "gauge.with.dots.needle.100percent", nota: ""),
        OpzioneScelta(id: "xhigh", nome: "Extra", breve: "Extra", icona: "gauge.with.dots.needle.100percent", nota: ""),
    ]
    // Non c'è la voce «predefinito»: dove non si sa ancora, vale la base (la stessa del programma sul Mac).
    static let modoBase = "auto", modelloBase = "claude-opus-5-5", impegnoBase = "medium"   // «auto» in tutte le chat senza una scelta
    static func impegno(_ id: String) -> OpzioneScelta { impegni.first { $0.id == id } ?? impegni.first { $0.id == impegnoBase }! }
    static let senzaChiedere = "bypassPermissions"
    static let avvisoSenzaChiedere = "In questa sessione Claude modificherà file ed eseguirà comandi sul Mac senza chiederti mai niente."
    static func modo(_ id: String) -> OpzioneScelta { modi.first { $0.id == id } ?? modi[0] }
    static func modello(_ id: String) -> OpzioneScelta { modelli.first { $0.id == id } ?? (id.isEmpty ? modelli.first { $0.id == modelloBase }! : OpzioneScelta(id: id, nome: id, breve: id, icona: "cpu", nota: "")) }
}

enum Protocollo {
    static let tipiEvento: Set<String> = ["risposta", "aggiornamento", "permesso", "permesso-chiuso", "fine", "domanda"]
    static func eUnaSessione(_ s: String) -> Bool { s.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"#, options: .regularExpression) != nil }

    static func leggi(_ testo: String) -> Ingresso? {
        guard testo != "pong", let dati = testo.data(using: .utf8),
              let v = try? JSONSerialization.jsonObject(with: dati) as? [String: Any], let tipo = v["tipo"] as? String else { return nil }
        func mac(_ o: Any?) -> StatoMac? {
            guard let m = o as? [String: Any], let c = m["collegato"] as? Bool else { return nil }
            return StatoMac(collegato: c, cartella: m["cartella"] as? String)
        }
        switch tipo {
        case "collegato": return mac(v["mac"]).map { .collegato(mac: $0) }
        case "mac": return mac(v).map { .mac($0) }
        case "evento":
            guard let seq = v["seq"] as? Int, let voce = v["voce"] as? [String: Any], let t = voce["tipo"] as? String, tipiEvento.contains(t) else { return nil }
            return .evento(seq: seq, voce: VoceRemota(tipo: t, sessione: voce["sessione"] as? String, testo: voce["testo"] as? String, permesso: voce["permesso"] as? String,
                strumento: voce["strumento"] as? String, descrizione: voce["descrizione"] as? String, anteprima: voce["anteprima"] as? String,
                scelta: voce["scelta"] as? String, ora: voce["ora"] as? String, origine: voce["origine"] as? String))
        case "consegnato": return (v["id"] as? String).map { .consegnato(id: $0, sessione: v["sessione"] as? String) }
        case "non-consegnato": return (v["id"] as? String).map { .nonConsegnato(id: $0, motivo: v["motivo"] as? String ?? "") }
        case "esito-permesso":
            guard let id = v["id"] as? String, let ok = v["ok"] as? Bool else { return nil }
            return .esitoPermesso(id: id, ok: ok, motivo: v["motivo"] as? String)
        case "ripreso": return (v["ultimo"] as? Int).map { .ripreso(ultimo: $0) }
        case "spostata":
            guard let da = v["da"] as? String, let a = v["a"] as? String, eUnaSessione(da), eUnaSessione(a) else { return nil }
            return .spostata(da: da, a: a)
        case "passata":
            guard let s = v["sessione"] as? String, eUnaSessione(s), let ok = v["ok"] as? Bool else { return nil }
            let a = (v["a"] as? String).flatMap { eUnaSessione($0) ? $0 : nil }
            return .passata(sessione: s, ok: ok, motivo: v["motivo"] as? String ?? "", a: ok ? a : nil)
        case "impostata":
            guard let s = v["sessione"] as? String, eUnaSessione(s), let ok = v["ok"] as? Bool else { return nil }
            return .impostata(sessione: s, modo: v["modo"] as? String ?? "default", modello: v["modello"] as? String ?? "", impegno: v["impegno"] as? String ?? "", ok: ok, motivo: v["motivo"] as? String ?? "")
        case "non-disponibile": return .nonDisponibile(richiesta: v["richiesta"] as? String ?? "", motivo: v["motivo"] as? String ?? "")
        case "elenco":
            guard let lista = v["sessioni"] as? [[String: Any]] else { return nil }
            return .elenco(lista.compactMap { s in
                guard let id = s["id"] as? String, eUnaSessione(id), let cartella = s["cartella"] as? String, let ultimo = s["ultimo"] as? Double else { return nil }
                return InfoSessione(id: id, titolo: s["titolo"] as? String ?? "Senza titolo", cartella: cartella, ultimo: ultimo,
                                    attiva: s["attiva"] as? Bool ?? false, telefono: s["telefono"] as? Bool ?? false,
                                    lavora: s["lavora"] as? Bool ?? false, attesa: s["attesa"] as? Bool ?? false,
                                    fissata: s["fissata"] as? Bool ?? false, remota: s["remota"] as? Bool ?? false,
                                    laterale: s["laterale"] as? Bool ?? false, alMac: s["alMac"] as? Bool ?? false, passo: s["passo"] as? String,
                                    modo: s["modo"] as? String ?? "default", modello: s["modello"] as? String ?? "", impegno: s["impegno"] as? String ?? "", daPassare: s["daPassare"] as? Bool ?? false)
            })
        case "cronologia":
            guard let s = v["sessione"] as? String, eUnaSessione(s), let lista = v["voci"] as? [[String: Any]], let inizio = v["inizio"] as? Int, let totale = v["totale"] as? Int else { return nil }
            let voci = lista.compactMap { x -> VoceCronologia? in
                guard let r = x["ruolo"] as? String, ["utente", "claude", "strumento"].contains(r), let t = x["testo"] as? String else { return nil }
                return VoceCronologia(ruolo: r, testo: t)
            }
            return .cronologia(sessione: s, voci: voci, inizio: inizio, totale: totale)
        default: return nil
        }
    }

    static func json(_ valore: [String: Any]) -> String {
        let dati = (try? JSONSerialization.data(withJSONObject: valore, options: [.sortedKeys])) ?? Data()
        return String(decoding: dati, as: UTF8.self)
    }
    // Un messaggio va in una sessione esistente oppure, per una sessione nuova, nella sua cartella.
    // Solo una sessione nuova può nascere con una modalità e un modello: per le altre c'è «imposta».
    static func messaggio(id: String, testo: String, sessione: String? = nil, cartella: String? = nil, modo: String? = nil, modello: String? = nil, impegno: String? = nil) -> String {
        var v: [String: Any] = ["tipo": "messaggio", "id": id, "testo": testo]
        if let sessione { v["sessione"] = sessione } else if let cartella {
            v["cartella"] = cartella
            if let modo { v["modo"] = modo }   // anche «Chiedi»: senza scelta il Mac usa «auto»
            if let modello, !modello.isEmpty { v["modello"] = modello }
            if let impegno, !impegno.isEmpty { v["impegno"] = impegno }
        }
        return json(v)
    }
    static func imposta(sessione: String, modo: String? = nil, modello: String? = nil, impegno: String? = nil) -> String {
        var v: [String: Any] = ["tipo": "imposta", "sessione": sessione]
        if let modo { v["modo"] = modo }
        if let modello { v["modello"] = modello }
        if let impegno { v["impegno"] = impegno }
        return json(v)
    }
    static func permesso(id: String, si: Bool) -> String { json(["tipo": "permesso", "id": id, "scelta": si ? "si" : "no"]) }
    static func riprendi(dopo: Int) -> String { json(["tipo": "riprendi", "dopo": dopo]) }
    static let elenco = #"{"tipo":"elenco"}"#
    static func cronologia(sessione: String, prima: Int? = nil) -> String {
        var v: [String: Any] = ["tipo": "cronologia", "sessione": sessione]
        if let prima { v["prima"] = prima }
        return json(v)
    }
    static func interrompi(sessione: String) -> String { json(["tipo": "interrompi", "sessione": sessione]) }
    static func passa(sessione: String) -> String { json(["tipo": "passa", "sessione": sessione]) }
    static func guardo(sessione: String?) -> String { json(["tipo": "guardo", "sessione": sessione.map { $0 as Any } ?? NSNull()]) }

    // I motivi del Worker e del Mac, in parole semplici.
    static func spiega(_ motivo: String) -> String {
        switch motivo {
        case "mac_scollegato": return "Il Mac non è collegato"
        case "nessuna_conferma": return "Il Mac non ha confermato"
        case "troppi_messaggi": return "Troppi messaggi: aspetta un minuto"
        case "id_ripetuto": return "Messaggio doppio"
        case "collegamento_caduto": return "Collegamento caduto prima della conferma"
        case "nessuna richiesta aperta con questo id": return "Richiesta già chiusa sul Mac"
        case "sessione_sconosciuta": return "Sessione non trovata sul Mac"
        case "cartella_non_ammessa": return "Cartella non ammessa"
        case "troppe_sessioni": return "Troppe sessioni al lavoro sul Mac: riprova tra poco"
        case "testo_non_valido": return "Messaggio non valido"
        case "al_lavoro": return "Claude sta ancora lavorando: aspetta che finisca"
        case "gia_sul_mac", "non_del_telefono": return "Da qui non hai scritto niente di nuovo: sul Mac c’è già tutto"
        case "app_non_aperta": return "Non sono riuscito ad aprire l’app Claude sul Mac"
        case "app_claude_assente": return "Sul Mac non trovo l’app Claude"
        case "errore_sul_mac": return "Errore sul Mac"
        case "scelta_non_valida": return "Scelta non ammessa"
        case "rifiutato_da_claude": return "Claude Code non l’ha accettata"
        case "nessuna_risposta": return "Il Mac non ha risposto"
        case "troppi_in_attesa": return "Ci sono già troppi messaggi in attesa del Mac"
        case "": return "Non consegnato"
        default: return motivo
        }
    }

    // «3 min», «4 h», «1g», poi la data: come l'elenco dell'app Claude.
    static func tempo(_ data: Date, adesso: Date = Date()) -> String {
        let s = max(0, adesso.timeIntervalSince(data))
        if s < 60 { return "ora" }
        if s < 3600 { return "\(Int(s / 60)) min" }
        if s < 86400 { return "\(Int(s / 3600)) h" }
        if s < 7 * 86400 { return "\(Int(s / 86400))g" }
        let f = DateFormatter(); f.locale = Locale(identifier: "it_IT"); f.dateFormat = "d MMM"
        return f.string(from: data)
    }
}

struct Elemento: Identifiable, Equatable, Codable {
    enum Tipo: String, Codable { case domanda, risposta, strumento, permesso, avviso }
    enum Stato: Equatable, Codable { case inViaggio, consegnato, nonConsegnato(String), aperto, sceltaInviata(Bool), chiuso(Bool), rifiutato(String) }
    var id: String
    var tipo: Tipo
    var testo: String
    var ora: Date
    var stato: Stato? = nil
    var strumento: String? = nil
    var anteprima: String? = nil
    var aVoce: Bool? = nil
}

// La chat di una sessione: la cronologia letta dal Mac, poi quello che è arrivato dopo.
struct Chat: Equatable, Codable {
    var storia: [Elemento] = []
    var inizio = 0               // posizione della prima voce di cronologia caricata
    var totale = 0
    var caricata = false
    var dopo: [Elemento] = []
    var lavora = false
    var cartella: String? = nil  // solo per una sessione nuova non ancora creata sul Mac
    var modo: String? = nil      // modalità e modello scelti per una sessione nuova, prima del primo messaggio
    var modello: String? = nil
    var impegno: String? = nil
    var elementi: [Elemento] { storia + dopo }
    var altrePrima: Bool { inizio > 0 }
    var permessoAperto: Bool { dopo.contains { $0.tipo == .permesso && ($0.stato == .aperto || $0.stato == .sceltaInviata(true) || $0.stato == .sceltaInviata(false)) } }
    static let massimo = 300
}

struct Archivio: Equatable, Codable {
    var mac = StatoMac(collegato: false, cartella: nil)
    var ultimoSeq = 0
    var sessioni: [InfoSessione] = []
    var elencoCaricato = false
    var chat: [String: Chat] = [:]
    var aperta: String? = nil    // la sessione sullo schermo: un id, oppure «nuova-…» per una sessione nuova

    private static let lettore: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
    private static func data(_ s: String?) -> Date { s.flatMap { lettore.date(from: $0) } ?? Date() }

    func info(_ chiave: String) -> InfoSessione? { sessioni.first { $0.id == chiave } }
    // Le cartelle dei progetti, dalla più usata di recente: per scegliere dove aprire una sessione nuova.
    var cartelle: [String] { var viste = Set<String>(); return sessioni.map(\.cartella).filter { viste.insert($0).inserted } }

    mutating func nuovaSessione(cartella: String, chiave: String) {
        chat[chiave] = Chat(caricata: true, cartella: cartella)
        aperta = chiave
    }

    mutating func domanda(id: String, testo: String, in chiave: String, ora: Date = Date()) {
        chat[chiave, default: Chat()].dopo.append(Elemento(id: id, tipo: .domanda, testo: testo, ora: ora, stato: .inViaggio))
        accorcia(chiave)
    }

    mutating func sceltaInviata(permesso: String, si: Bool) {
        modificaPermesso(permesso) { $0.stato = .sceltaInviata(si) }
    }

    // Il collegamento è caduto: i messaggi senza conferma restano senza conferma (mai un successo finto).
    mutating func collegamentoCaduto() {
        mac.collegato = false
        for k in chat.keys { chat[k]?.lavora = false }   // lo stato vero arriva con l'elenco, appena il Mac risponde
        for i in sessioni.indices { sessioni[i].lavora = false }
        nonConsegnatiTutti(Protocollo.spiega("collegamento_caduto"))
    }

    mutating func applica(_ ingresso: Ingresso) {
        switch ingresso {
        case .collegato(let m), .mac(let m):
            mac = m
            if !m.collegato { nonConsegnatiTutti(Protocollo.spiega("mac_scollegato")) }
        case .consegnato(let id, let sessione):
            guard let chiave = chiaveDi(domanda: id), var c = chat[chiave], let i = c.dopo.lastIndex(where: { $0.id == id }) else { return }
            c.dopo[i].stato = .consegnato
            c.lavora = true
            chat[chiave] = c
            // Una sessione nuova (o una copia) ha preso il suo id sul Mac: la chat passa lì.
            if let sessione, sessione != chiave { sposta(da: chiave, a: sessione) }
            segnaSessione(sessione ?? chiave) { $0.lavora = true; $0.attiva = true; $0.ultimo = Date().timeIntervalSince1970 * 1000 }
        case .nonConsegnato(let id, let motivo):
            guard let chiave = chiaveDi(domanda: id), let i = chat[chiave]?.dopo.lastIndex(where: { $0.id == id }) else { return }
            chat[chiave]?.dopo[i].stato = .nonConsegnato(Protocollo.spiega(motivo))
        case .esitoPermesso(let id, let ok, let motivo):
            if !ok { modificaPermesso(id) { $0.stato = .rifiutato(Protocollo.spiega(motivo ?? "")) } }
        case .ripreso(let ultimo):
            // Il servizio dice l'ultimo evento che ha: se è più indietro del nostro, è stato azzerato e si riparte da lì
            // (altrimenti gli eventi nuovi sembrerebbero «già visti»).
            ultimoSeq = ultimo
        case .spostata(let da, let a):
            sposta(da: da, a: a)
        case .nonDisponibile(let richiesta, let motivo):
            if richiesta == "passa", let chiave = aperta { avviso("Non passata al Mac: " + Protocollo.spiega(motivo).lowercased() + ".", in: chiave) }
        case .passata(let sessione, let ok, let motivo, let a):
            // «Continua sul Mac»: se è andata, la sessione ora è dell'app Claude (e può avere cambiato id).
            if ok {
                let chiave = a ?? sessione
                sposta(da: sessione, a: chiave)
                chat[chiave]?.lavora = false
                avviso("Aperta nell’app Claude sul Mac: lì trovi tutta la conversazione. Se poi scrivi ancora da qui, riparto da quello che c’è sul Mac.", in: chiave)
            } else {
                avviso("Non passata al Mac: " + Protocollo.spiega(motivo).lowercased() + ".", in: sessione)
            }
        case .impostata(let sessione, let modo, let modello, let impegno, let ok, let motivo):
            // Vale quello che dice il Mac: la scelta risulta cambiata solo se lui lo conferma.
            if let i = sessioni.firstIndex(where: { $0.id == sessione }) { sessioni[i].modo = modo; sessioni[i].modello = modello; sessioni[i].impegno = impegno }
            if !ok { avviso("Non cambiato: " + Protocollo.spiega(motivo).lowercased() + ".", in: sessione) }
        case .elenco(let lista):
            sessioni = lista.sorted { $0.ultimo > $1.ultimo }
            elencoCaricato = true
            // Se Claude sta lavorando lo sa il Mac: la chat si allinea (niente rotelline rimaste accese).
            for info in lista where chat[info.id] != nil { chat[info.id]?.lavora = info.lavora }
        case .cronologia(let sessione, let voci, let inizio, let totale):
            cronologia(sessione: sessione, voci: voci, inizio: inizio, totale: totale)
        case .evento(let seq, let voce):
            guard seq > ultimoSeq else { return }   // già visto
            ultimoSeq = seq
            evento(seq: seq, voce: voce)
        }
    }

    private mutating func evento(seq: Int, voce: VoceRemota) {
        let chiave = voce.sessione ?? "senza-sessione", ora = Self.data(voce.ora)
        var c = chat[chiave, default: Chat()]
        switch voce.tipo {
        case "domanda":
            // Una richiesta detta a voce e consegnata al Mac (la crea il Worker solo dopo la conferma).
            c.dopo.append(Elemento(id: "e-\(seq)", tipo: .domanda, testo: voce.testo ?? "", ora: ora, stato: .consegnato, aVoce: voce.origine == "voce"))
            c.lavora = true
        case "risposta":
            c.dopo.append(Elemento(id: "e-\(seq)", tipo: .risposta, testo: voce.testo ?? "", ora: ora))
        case "aggiornamento":
            // Gli strumenti di fila stanno in una riga sola, come nella cronologia.
            if let u = c.dopo.indices.last, c.dopo[u].tipo == .strumento { c.dopo[u].testo += "\n" + (voce.testo ?? "") }
            else { c.dopo.append(Elemento(id: "e-\(seq)", tipo: .strumento, testo: voce.testo ?? "", ora: ora)) }
        case "permesso":
            guard let p = voce.permesso else { return }
            c.dopo.append(Elemento(id: "p-" + p, tipo: .permesso, testo: voce.descrizione ?? "", ora: ora, stato: .aperto, strumento: voce.strumento, anteprima: voce.anteprima))
        case "permesso-chiuso":
            guard let p = voce.permesso, let i = c.dopo.lastIndex(where: { $0.id == "p-" + p }) else { chat[chiave] = c; return }
            c.dopo[i].stato = .chiuso(voce.scelta == "si")
        case "fine":
            c.lavora = false
            if let t = voce.testo, !t.isEmpty { c.dopo.append(Elemento(id: "e-\(seq)", tipo: .avviso, testo: t, ora: ora)) }
        default: return
        }
        chat[chiave] = c
        accorcia(chiave)
        let lavora = c.lavora, attesa = c.permessoAperto
        segnaSessione(chiave) { $0.lavora = lavora; $0.attesa = attesa; $0.ultimo = max($0.ultimo, ora.timeIntervalSince1970 * 1000) }
    }

    private mutating func cronologia(sessione: String, voci: [VoceCronologia], inizio: Int, totale: Int) {
        let nuove = voci.enumerated().map { i, v in
            Elemento(id: "h-\(inizio + i)", tipo: v.ruolo == "utente" ? .domanda : v.ruolo == "claude" ? .risposta : .strumento, testo: v.testo, ora: .distantPast)
        }
        var c = chat[sessione, default: Chat()]
        if inizio + voci.count >= totale {
            // La pagina più recente: sostituisce quella vecchia (tiene le pagine precedenti già caricate) e assorbe
            // quello che era arrivato dopo e ora sta nella cronologia. Restano i messaggi non ancora confermati e i
            // permessi aperti.
            let precedenti = c.caricata ? c.storia.filter { (Int($0.id.dropFirst(2)) ?? 0) < inizio } : []
            c.storia = precedenti + nuove
            c.inizio = precedenti.isEmpty ? inizio : min(c.inizio, inizio)
            c.dopo = c.dopo.filter { e in
                switch e.stato {
                case .inViaggio, .nonConsegnato, .aperto, .sceltaInviata: return true
                default: return false
                }
            }
        } else {
            let gia = Set(c.storia.map(\.id))
            c.storia = nuove.filter { !gia.contains($0.id) } + c.storia
            c.inizio = min(c.inizio, inizio)
        }
        c.totale = totale
        c.caricata = true
        chat[sessione] = c
    }

    private mutating func avviso(_ testo: String, in chiave: String, ora: Date = Date()) {
        guard chat[chiave] != nil else { return }
        chat[chiave]?.dopo.append(Elemento(id: "a-" + UUID().uuidString, tipo: .avviso, testo: testo, ora: ora))
        accorcia(chiave)
    }

    private mutating func sposta(da: String, a: String) {
        guard da != a else { return }
        if let vecchia = chat.removeValue(forKey: da) {
            var c = chat[a] ?? vecchia
            if chat[a] != nil { c.dopo = vecchia.dopo + c.dopo; c.lavora = c.lavora || vecchia.lavora }
            if !c.caricata { c.storia = vecchia.storia; c.inizio = vecchia.inizio; c.totale = vecchia.totale; c.caricata = vecchia.caricata }
            c.cartella = nil; c.modo = nil; c.modello = nil; c.impegno = nil
            chat[a] = c
        }
        if aperta == da { aperta = a }
        // Nell'elenco la copia prende il posto dell'originale finché il Mac non manda l'elenco nuovo.
        if !sessioni.contains(where: { $0.id == a }), let i = sessioni.firstIndex(where: { $0.id == da }) {
            var copia = sessioni[i]; copia.id = a; copia.telefono = true; copia.attiva = true
            sessioni.insert(copia, at: 0)
        }
    }

    private func chiaveDi(domanda id: String) -> String? { chat.first { $0.value.dopo.contains { $0.id == id && $0.tipo == .domanda } }?.key }
    private mutating func modificaPermesso(_ id: String, _ f: (inout Elemento) -> Void) {
        for (k, var c) in chat {
            if let i = c.dopo.lastIndex(where: { $0.id == "p-" + id }) { f(&c.dopo[i]); chat[k] = c; return }
        }
    }
    private mutating func nonConsegnatiTutti(_ motivo: String) {
        for (k, var c) in chat {
            var cambiato = false
            for i in c.dopo.indices where c.dopo[i].stato == .inViaggio { c.dopo[i].stato = .nonConsegnato(motivo); cambiato = true }
            if cambiato { chat[k] = c }
        }
    }
    private mutating func segnaSessione(_ id: String, _ f: (inout InfoSessione) -> Void) {
        guard let i = sessioni.firstIndex(where: { $0.id == id }) else { return }
        f(&sessioni[i])
        sessioni.sort { $0.ultimo > $1.ultimo }
    }
    private mutating func accorcia(_ chiave: String) {
        guard var c = chat[chiave], c.dopo.count > Chat.massimo else { return }
        c.dopo.removeFirst(c.dopo.count - Chat.massimo); chat[chiave] = c
    }
}

// La chiamata vocale (gpt-live-1 attraverso il Worker): cosa arriva e cosa si manda. Senza audio né rete.
enum IngressoVoce: Equatable {
    case pronta
    case audio(Data)
    case interrompi                 // l'utente ha cominciato a parlare: si ferma la voce che sta suonando
    case testoUtente(String)
    case testoVoce(String)
    case delega                     // la voce sta passando un compito a Claude Code
    case errore(String)
    case chiusa(String)
}

enum VoceProtocollo {
    static let campionamento = 24000

    static func leggi(_ testo: String) -> IngressoVoce? {
        guard let dati = testo.data(using: .utf8), let v = try? JSONSerialization.jsonObject(with: dati) as? [String: Any] else { return nil }
        if let tipo = v["tipo"] as? String {
            switch tipo {
            case "voce.pronta": return .pronta
            case "voce.errore": return .errore(v["codice"] as? String ?? "")
            case "voce.chiusa": return .chiusa(v["motivo"] as? String ?? "")
            default: return nil
            }
        }
        switch v["type"] as? String {
        case "session.output_audio.delta": return (v["delta"] as? String).flatMap { Data(base64Encoded: $0) }.map { .audio($0) }
        case "session.input_audio.speech_started": return .interrompi
        case "session.input_transcript.delta": return (v["delta"] as? String).map { .testoUtente($0) }
        case "session.output_transcript.delta": return (v["delta"] as? String).map { .testoVoce($0) }
        case "session.delegation.created": return .delega
        default: return nil
        }
    }

    static func audio(_ pcm: Data) -> String { "{\"type\":\"session.input_audio.append\",\"audio\":\"\(pcm.base64EncodedString())\"}" }
    static let fine = "{\"tipo\":\"fine\"}"

    // L'indirizzo della voce si ricava da quello della chat: …/api/app → …/api/voce. Sempre wss; ws solo verso
    // questo stesso computer (le prove in locale).
    static func indirizzo(daChat: String) -> URL? {
        guard daChat.hasSuffix("/api/app"), let url = URL(string: String(daChat.dropLast("/api/app".count)) + "/api/voce") else { return nil }
        let locale = url.host == "127.0.0.1" || url.host == "localhost"
        return url.scheme == "wss" || (url.scheme == "ws" && locale) ? url : nil
    }

    static func spiega(_ motivo: String) -> String {
        switch motivo {
        case "fine", "": return "Chiamata chiusa."
        case "tempo_finito": return "Chiamata chiusa: durata massima di 15 minuti."
        case "sostituito": return "Chiamata aperta da un altro posto."
        case "voce_non_configurata": return "La voce scelta non è ancora attiva sul servizio."
        case "formato_audio": return "La voce scelta non è impostata bene sul servizio (formato dell’audio)."
        case let m where m.hasPrefix("elevenlabs_"): return "La voce di ElevenLabs ha chiuso la chiamata."
        case "troppi_dati": return "Chiamata chiusa: troppi dati audio."
        case let m where m.hasPrefix("openai_"): return "La voce di OpenAI ha chiuso la chiamata."
        default: return "Chiamata chiusa (\(motivo))."
        }
    }
}

// I sottotitoli della chiamata: l'ultima frase dell'utente e l'ultima della voce.
struct Sottotitoli: Equatable {
    var utente = ""
    var voce = ""
    private var ultimoUtente = false
    static let massimo = 280

    mutating func applica(_ i: IngressoVoce) {
        switch i {
        case .testoUtente(let t):
            if !ultimoUtente { utente = "" }
            utente = Self.coda(utente + t); ultimoUtente = true
        case .testoVoce(let t):
            if ultimoUtente { voce = "" }
            voce = Self.coda(voce + t); ultimoUtente = false
        default: break
        }
    }
    private static func coda(_ s: String) -> String { s.count > massimo ? "…" + String(s.suffix(massimo)) : s }
}

// --- la voce scelta -------------------------------------------------------------------------------------------------------
// Vale per il telefono e per l'orologio, quindi sta nel servizio (/api/voce/preferenze): qui solo come si legge.
struct VoceDisponibile: Equatable, Identifiable {
    var fornitore: String        // elevenlabs oppure openai
    var voce: String
    var nome: String
    var id: String { fornitore + ":" + voce }
}

struct CatalogoVoci: Equatable {
    var voci: [VoceDisponibile] = []
    var scelta: String? = nil                // l'id della voce scelta («fornitore:voce»)
    var pronti: [String: Bool] = [:]         // quali fornitori sono pronti sul servizio
    static let fornitori = ["elevenlabs", "openai"]

    var sceltaAttuale: VoceDisponibile? { voci.first { $0.id == scelta } }
    func voci(di fornitore: String) -> [VoceDisponibile] { voci.filter { $0.fornitore == fornitore } }
    static func nome(fornitore: String) -> String { fornitore == "elevenlabs" ? "ElevenLabs" : fornitore == "openai" ? "OpenAI gpt-live-1" : fornitore }

    static func leggi(_ dati: Data) -> CatalogoVoci? {
        guard let v = try? JSONSerialization.jsonObject(with: dati) as? [String: Any], let gruppi = v["voci"] as? [String: Any] else { return nil }
        var c = CatalogoVoci()
        for f in fornitori {
            for x in gruppi[f] as? [[String: Any]] ?? [] {
                if let id = x["id"] as? String, let nome = x["nome"] as? String, !id.isEmpty { c.voci.append(VoceDisponibile(fornitore: f, voce: id, nome: nome)) }
            }
        }
        if let s = v["scelta"] as? [String: Any], let f = s["fornitore"] as? String, let voce = s["voce"] as? String { c.scelta = f + ":" + voce }
        c.pronti = (v["pronti"] as? [String: Bool]) ?? [:]
        return c.voci.isEmpty ? nil : c
    }

    // …/api/app (wss) → l'indirizzo di base per le richieste semplici (https). http solo verso questo computer (prove).
    static func base(daChat indirizzo: String) -> URL? {
        guard indirizzo.hasSuffix("/api/app"), var c = URLComponents(string: String(indirizzo.dropLast("/api/app".count))) else { return nil }
        let locale = c.host == "127.0.0.1" || c.host == "localhost"
        if c.scheme == "wss" { c.scheme = "https" } else if c.scheme == "ws", locale { c.scheme = "http" } else { return nil }
        return c.url
    }
}
