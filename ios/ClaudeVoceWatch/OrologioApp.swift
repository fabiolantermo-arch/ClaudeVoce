import AppIntents
import SwiftUI

// ClaudeVoce sull'Apple Watch. Come la scheda Code dell'app Claude, in piccolo: l'elenco delle sessioni del Mac, e
// dentro una sessione si parla. Niente tastiera: sull'orologio si usa la voce, e si risponde ai permessi con due tasti.
@main
struct ClaudeVoceOrologioApp: App {
    @StateObject private var orologio = Orologio()
    @StateObject private var voce = VoceOrologio()

    var body: some Scene {
        WindowGroup {
            ElencoOrologio().environmentObject(orologio).environmentObject(voce).tint(Tema.arancio)
        }
    }
}

// «Parla con Claude» per Comandi Rapidi e Tasto Azione: apre l'app, entra nell'ultima sessione usata a voce
// (altrimenti la più recente) e fa partire la chiamata. Lo stesso nome su iPhone e orologio.
@MainActor final class RichiestaVoce: ObservableObject {
    static let condivisa = RichiestaVoce()
    static let chiaveUltima = "ultimaSessioneVoce"
    @Published var chiesta: Date?
}

struct ParlaConClaudeIntent: AppIntent {
    static let title: LocalizedStringResource = "Parla con Claude"
    static let description = IntentDescription("Apre ClaudeVoce e avvia la voce sull’ultima sessione usata.")
    static let openAppWhenRun = true
    @MainActor func perform() async throws -> some IntentResult { RichiestaVoce.condivisa.chiesta = Date(); return .result() }
}

struct ScorciatoieClaudeVoce: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ParlaConClaudeIntent(), phrases: ["Parla con \(.applicationName)"], shortTitle: "Parla con Claude", systemImageName: "waveform")
    }
}

enum Tema {
    static let arancio = Color(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255)
    static let azzurro = Color(red: 0.36, green: 0.62, blue: 0.96)
    static let tenue = Color.gray
}

// Il cerchietto dell'app Claude: un anello tenue con un arco azzurro che gira, finché Claude lavora.
// L'angolo viene dall'orologio (non da un'animazione avviata alla comparsa, che nelle righe dell'elenco restava ferma).
struct CerchioCheGira: View {
    var misura: CGFloat = 12
    var body: some View {
        TimelineView(.animation) { momento in
            let angolo = momento.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.9) / 0.9 * 360
            ZStack {
                Circle().stroke(Tema.tenue.opacity(0.4), lineWidth: 1.6)
                Circle().trim(from: 0, to: 0.28).stroke(Tema.azzurro, style: StrokeStyle(lineWidth: 1.6, lineCap: .round)).rotationEffect(.degrees(angolo))
            }
        }
        .frame(width: misura, height: misura)
        .accessibilityLabel("Claude sta lavorando")
    }
}

// --- elenco -------------------------------------------------------------------------------------------------------------
struct ElencoOrologio: View {
    @EnvironmentObject private var orologio: Orologio
    @EnvironmentObject private var voce: VoceOrologio
    @ObservedObject private var richiesta = RichiestaVoce.condivisa
    @State private var percorso: [String] = {
        #if DEBUG
        // Solo per le prove nel simulatore: si può partire già dentro una sessione.
        if let id = UserDefaults.standard.string(forKey: "apriProva"), Protocollo.eUnaSessione(id) || id == "voci" { return [id] }
        #endif
        return []
    }()

    // Come sull'iPhone: di base le sessioni col Controllo remoto (l'elenco dell'app Claude), più quelle nate dal telefono.
    private var sessioni: [InfoSessione] { Filtro.remote.applica(orologio.archivio.sessioni) }

    var body: some View {
        NavigationStack(path: $percorso) {
            List {
                // Collegato: basta il pallino verde nel titolo. La riga compare solo quando c'è qualcosa da dire.
                if !(orologio.linea == .pronta && orologio.archivio.mac.collegato) { Dispositivo() }
                if orologio.linea == .mancaChiave {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Apri ClaudeVoce sull’iPhone per collegare l’orologio.").font(.footnote)
                        Button("Riprova") { orologio.chiediChiave() }
                    }
                } else if sessioni.isEmpty {
                    Text(orologio.archivio.elencoCaricato ? "Nessuna sessione." : orologio.archivio.mac.collegato ? "Carico le sessioni…" : "Le sessioni compaiono quando il Mac è collegato.")
                        .font(.footnote).foregroundStyle(Tema.tenue)
                }
                ForEach(sessioni) { s in
                    NavigationLink(value: s.id) { RigaOrologio(sessione: s) }
                }
            }
            .navigationTitle {
                HStack(spacing: 5) {
                    Text("Code").foregroundStyle(Tema.arancio).fixedSize()   // «Code Mac» sull'orologio vero veniva troncato («Code…»)
                    Circle().fill(orologio.linea == .pronta && orologio.archivio.mac.collegato ? Color.green : Tema.tenue).frame(width: 8, height: 8)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(orologio.linea == .pronta && orologio.archivio.mac.collegato ? "Code, Mac collegato" : "Code, Mac non collegato")
            }
            .navigationDestination(for: String.self) { id in
                if id == "voci" { ElencoVoci(indirizzo: orologio.indirizzo, chiave: orologio.chiave) }
                else if id.hasPrefix("scelte:") { ScelteOrologio(id: String(id.dropFirst(7))) }
                else { SessioneOrologio(id: id) }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: "voci") { Image(systemName: "person.wave.2.fill").foregroundStyle(.white) }
                        .accessibilityLabel("Cambia voce").disabled(orologio.linea == .mancaChiave)
                }
            }
        }
        .task(id: richiesta.chiesta) { await parla() }
        // Finché l'app è sullo schermo: gli eventi ogni 3 secondi, l'elenco ogni 12.
        .task {
            var giro = 0
            while !Task.isCancelled {
                await orologio.aggiorna(conElenco: giro % 4 == 0)
                giro += 1
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
    }

    // La richiesta arrivata da «Parla con Claude»: si aspetta il collegamento (al massimo 20 secondi), poi si parte.
    private func parla() async {
        guard let quando = richiesta.chiesta, Date().timeIntervalSince(quando) < 30, !voce.attiva else { return }
        for _ in 0..<40 {
            if orologio.linea == .pronta, orologio.archivio.mac.collegato, !sessioni.isEmpty { break }
            try? await Task.sleep(nanoseconds: 500_000_000)
            if Task.isCancelled { return }
        }
        let ultima = UserDefaults.standard.string(forKey: RichiestaVoce.chiaveUltima)
        guard orologio.linea == .pronta, orologio.archivio.mac.collegato,
              let s = sessioni.first(where: { $0.id == ultima }) ?? sessioni.max(by: { $0.data < $1.data }) else { return }
        percorso = [s.id]
        UserDefaults.standard.set(s.id, forKey: RichiestaVoce.chiaveUltima)
        await voce.avvia(indirizzoChat: orologio.indirizzo, chiave: orologio.chiave, sessione: s.id)
    }
}

struct Dispositivo: View {
    @EnvironmentObject private var orologio: Orologio
    var body: some View {
        let mac = orologio.archivio.mac
        let acceso = orologio.linea == .pronta && mac.collegato
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Circle().fill(acceso ? Color.green : Tema.tenue).frame(width: 7, height: 7)
                Text(acceso ? "Mac collegato" : "Mac").font(.footnote).lineLimit(1)
            }
            if !acceso { Text(stato).font(.caption2).foregroundStyle(Tema.tenue) }
        }
        .accessibilityElement(children: .combine)
    }
    private var stato: String {
        switch orologio.linea {
        case .mancaChiave: return "Manca la chiave"
        case .carico: return "Mi collego…"
        case .errore(let m): return m
        case .pronta: return orologio.archivio.mac.collegato ? "Mac collegato" : "Il Mac non è collegato"
        }
    }
}

struct RigaOrologio: View {
    @EnvironmentObject private var orologio: Orologio
    let sessione: InfoSessione
    var body: some View {
        let chat = orologio.archivio.chat[sessione.id]
        let attesa = sessione.attesa || (chat?.permessoAperto ?? false)
        let lavora = sessione.lavora || sessione.alMac || (chat?.lavora ?? false)
        HStack(alignment: .top, spacing: 8) {
            Group {
                if lavora && !attesa { CerchioCheGira(misura: 11) }
                else { Circle().stroke(Tema.tenue, lineWidth: 1.2).frame(width: 11, height: 11) }
            }
            .padding(.top, 4)
            VStack(alignment: .leading, spacing: 1) {
                Text(sessione.titolo).font(.body).lineLimit(2)
                    .foregroundStyle(sessione.attiva || lavora || attesa ? Color.primary : Color.primary.opacity(0.62))
                Text((attesa ? "Ti aspetta · " : "") + Protocollo.tempo(sessione.data)).font(.caption2).foregroundStyle(attesa ? Tema.azzurro : Tema.tenue)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

// --- una sessione: si parla -----------------------------------------------------------------------------------------------
struct SessioneOrologio: View {
    @EnvironmentObject private var orologio: Orologio
    @EnvironmentObject private var voce: VoceOrologio
    let id: String

    private var info: InfoSessione? { orologio.archivio.info(id) }
    private var chat: Chat { orologio.archivio.chat[id] ?? Chat() }
    private var miaChiamata: Bool { voce.attiva && voce.sessione == id }
    private var lavora: Bool { chat.lavora || (info?.lavora ?? false) || (info?.alMac ?? false) }
    private var permessi: [Elemento] { chat.elementi.filter { $0.tipo == .permesso && $0.stato != .chiuso(true) && $0.stato != .chiuso(false) }.suffix(2) }

    // Le ultime voci della chat, dalla più recente: si scorrono con la corona. I permessi hanno la loro scheda.
    private var ultime: [Elemento] { Array(chat.elementi.filter { $0.tipo != .permesso && !$0.testo.isEmpty }.suffix(14).reversed()) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                // Il titolo sta qui, su due righe: nella barra in alto, tra i due tasti, restava troncato (utente).
                Text(info?.titolo ?? "Sessione").font(.footnote.weight(.semibold)).foregroundStyle(Tema.arancio).lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                tasto                                   // «Parla» resta sempre in alto
                statoRiga
                ForEach(permessi) { PermessoOrologio(elemento: $0) }
                if case .chiusa(let motivo) = voce.fase, voce.sessione == id { Text(motivo).font(.caption2).foregroundStyle(Tema.tenue) }
                if !ultime.isEmpty { Divider().padding(.vertical, 2) }
                ForEach(ultime) { VoceChatOrologio(elemento: $0) }
            }
            .padding(.horizontal, 2)
        }
        .navigationTitle("")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink(value: "scelte:" + id) { Image(systemName: "slider.horizontal.3").foregroundStyle(.white) }
                    .accessibilityLabel("Permessi, modello e impegno")
            }
        }
        // La chat si rilegge dal Mac all'apertura e poi ogni 10 secondi, finché la schermata è aperta.
        .task(id: id) {
            while !Task.isCancelled {
                await orologio.caricaChat(id)
                try? await Task.sleep(nanoseconds: 10_000_000_000)
            }
        }
    }

    @ViewBuilder private var statoRiga: some View {
        if miaChiamata {
            HStack(spacing: 6) {
                Image(systemName: "waveform").foregroundStyle(Tema.arancio).symbolEffect(.pulse, isActive: voce.fase == .parla || voce.fase == .apertura)
                Text(faseVoce).font(.caption).bold()
                Spacer()
                Text(String(format: "%d:%02d", voce.secondi / 60, voce.secondi % 60)).font(.caption2.monospacedDigit()).foregroundStyle(Tema.tenue)
            }
            if voce.delega { Text("Passo la richiesta a Claude Code…").font(.caption2).foregroundStyle(Tema.tenue) }
        }
        if lavora {
            HStack(spacing: 6) {
                CerchioCheGira(misura: 11)
                Text(passo ?? (chat.lavora || info?.lavora == true ? "Claude sta lavorando…" : "Claude sta lavorando sul Mac…")).font(.caption2).foregroundStyle(Tema.tenue).lineLimit(2)
            }
        }
    }
    private var faseVoce: String {
        switch voce.fase {
        case .apertura: return "Mi collego…"
        case .ascolto: return "Ti ascolto"
        case .parla: return "Parla"
        default: return ""
        }
    }
    // L'ultimo passo di Claude Code (lo strumento che sta usando), in una riga.
    private var passo: String? {
        if chat.lavora, let u = chat.elementi.last, u.tipo == .strumento { return u.testo.split(separator: "\n").last.map(String.init) }
        // Se Claude lavora sul Mac (non dal telefono né dall'orologio), il passo lo dice l'elenco.
        if !chat.lavora, info?.alMac == true, let p = info?.passo { return "Sul Mac: " + p }
        return nil
    }

    @ViewBuilder private var tasto: some View {
        if miaChiamata {
            Button(role: .destructive) { voce.chiudi() } label: { Label("Chiudi", systemImage: "phone.down.fill").frame(maxWidth: .infinity) }
                .accessibilityIdentifier("Chiudi")
        } else if voce.attiva {
            Button { voce.chiudi() } label: { Text("Chiudi l’altra chiamata").frame(maxWidth: .infinity) }
        } else {
            Button {
                UserDefaults.standard.set(id, forKey: RichiestaVoce.chiaveUltima)
                Task { await voce.avvia(indirizzoChat: orologio.indirizzo, chiave: orologio.chiave, sessione: id) }
            } label: { Label("Parla", systemImage: "waveform").frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent).tint(Tema.arancio)
                .disabled(orologio.linea != .pronta || !orologio.archivio.mac.collegato)
                .accessibilityIdentifier("Parla")
        }
    }
}

// Una voce della chat, in piccolo: quello che hai chiesto tu in un riquadro a destra, la risposta di Claude a sinistra,
// gli strumenti in una riga tenue.
struct VoceChatOrologio: View {
    let elemento: Elemento
    private var testo: String {
        let pulito = (try? AttributedString(markdown: elemento.testo, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)).characters).map { String($0) } ?? elemento.testo
        return pulito.count > 600 ? String(pulito.prefix(600)) + "…" : pulito
    }
    var body: some View {
        switch elemento.tipo {
        case .domanda:
            Text(testo).font(.footnote).padding(.horizontal, 8).padding(.vertical, 5)
                .background(Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 10))
                .frame(maxWidth: .infinity, alignment: .trailing)
        case .risposta:
            Text(testo).font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
        case .strumento:
            Text(elemento.testo.split(separator: "\n").last.map(String.init) ?? "").font(.caption2).foregroundStyle(Tema.tenue).lineLimit(1)
        default:
            Text(testo).font(.caption2).foregroundStyle(Tema.tenue)
        }
    }
}

// Permessi, modello e impegno di una sessione, come sul telefono.
struct ScelteOrologio: View {
    @EnvironmentObject private var orologio: Orologio
    let id: String
    @State private var chiediSenzaChiedere = false
    private var info: InfoSessione? { orologio.archivio.info(id) }

    var body: some View {
        List {
            Picker("Permessi", selection: Binding(get: { info?.modo ?? "default" }, set: { m in if m == Scelte.senzaChiedere { chiediSenzaChiedere = true } else { Task { await orologio.imposta(sessione: id, modo: m) } } })) {
                ForEach(Scelte.modi) { m in Text(m.nome).tag(m.id) }
            }
            .pickerStyle(.navigationLink).accessibilityIdentifier("Permessi")
            Picker("Modello", selection: Binding(get: { Scelte.modello(info?.modello ?? "").id }, set: { m in Task { await orologio.imposta(sessione: id, modello: m) } })) {
                ForEach(Scelte.modelli) { m in Text(m.nome).tag(m.id) }
            }
            .pickerStyle(.navigationLink).accessibilityIdentifier("Modello")
            Picker("Impegno", selection: Binding(get: { Scelte.impegno(info?.impegno ?? "").id }, set: { m in Task { await orologio.imposta(sessione: id, impegno: m) } })) {
                ForEach(Scelte.impegni) { m in Text(m.nome).tag(m.id) }
            }
            .pickerStyle(.navigationLink).accessibilityIdentifier("Impegno")
            if !orologio.notaScelta.isEmpty { Text(orologio.notaScelta).font(.caption2).foregroundStyle(.red) }
        }
        .disabled(orologio.impostando || info == nil)
        .navigationTitle("Scelte")
        .confirmationDialog("Ignora i permessi", isPresented: $chiediSenzaChiedere, titleVisibility: .visible) {
            Button("Attiva", role: .destructive) { Task { await orologio.imposta(sessione: id, modo: Scelte.senzaChiedere) } }
            Button("Annulla", role: .cancel) {}
        } message: { Text(Scelte.avvisoSenzaChiedere) }
    }
}

struct PermessoOrologio: View {
    @EnvironmentObject private var orologio: Orologio
    let elemento: Elemento
    private var permesso: String { String(elemento.id.dropFirst(2)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Label("Claude vuole usare \(elemento.strumento ?? "uno strumento")", systemImage: "hand.raised").font(.caption).bold().foregroundStyle(Tema.arancio)
            if !elemento.testo.isEmpty { Text(elemento.testo).font(.caption2).lineLimit(4) }
            switch elemento.stato {
            case .aperto:
                if orologio.inInvio.contains(permesso) { ProgressView() }
                else {
                    HStack {
                        Button("Nega") { Task { await orologio.rispondi(permesso: permesso, si: false) } }.accessibilityIdentifier("Nega")
                        Button("Consenti") { Task { await orologio.rispondi(permesso: permesso, si: true) } }.buttonStyle(.borderedProminent).tint(Tema.arancio).accessibilityIdentifier("Consenti")
                    }
                    .font(.caption)
                }
            case .sceltaInviata(let si): Text(si ? "Consenso inviato…" : "Rifiuto inviato…").font(.caption2).foregroundStyle(Tema.tenue)
            case .rifiutato(let motivo): Text(motivo).font(.caption2).foregroundStyle(.red)
            default: EmptyView()
            }
        }
        .padding(8)
        .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    }
}
