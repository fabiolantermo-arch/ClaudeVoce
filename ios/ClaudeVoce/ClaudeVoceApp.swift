import AppIntents
import SwiftUI
import UIKit

@main
struct ClaudeVoceApp: App {
    @StateObject private var collegamento = Collegamento()
    @StateObject private var voce = VoceChiamata()
    @Environment(\.scenePhase) private var fase

    var body: some Scene {
        WindowGroup {
            Radice().environmentObject(collegamento).environmentObject(voce).tint(Tema.arancio)
        }
        .onChange(of: fase) { _, nuova in
            // In sottofondo una chiamata aperta continua, come una telefonata (audio in sottofondo; utente, 23 dicembre
            // 2026: «Deve funzionare anche se cambio app»). Senza chiamata l'audio «da chiamata» si rilascia sempre
            // (altrimenti l'auto vede una chiamata aperta appena si collega il Bluetooth); a fine chiamata lo rilascia
            // la chiamata stessa, anche in sottofondo.
            if nuova == .active { collegamento.avvia() } else if nuova == .background { if !voce.attiva { voce.rilasciaAudio() }; collegamento.ferma() }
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

// Colori e caratteri sul modello dell'app Claude: fondo avorio (scuro di sera), accento terracotta.
enum Tema {
    static func colore(_ chiaro: UInt32, _ scuro: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: scuro) : UIColor(rgb: chiaro) })
    }
    static let arancio = Color(UIColor(rgb: 0xD97757))
    static let fondo = colore(0xFAF9F5, 0x1F1E1D)
    static let superficie = colore(0xFFFFFF, 0x2A2927)
    static let bolla = colore(0xEFEDE6, 0x393836)
    static let bordo = colore(0xE3E0D7, 0x3E3D3A)
    static let tenue = colore(0x73716B, 0x9C9A92)
    static let pulsante = colore(0x1F1E1D, 0xF5F4EF)        // «Nuova sessione»: nero di giorno, bianco di sera
    static let suPulsante = colore(0xFFFFFF, 0x1F1E1D)
    // Come le risposte dell'app Claude sull'iPhone: carattere di sistema, senza grazie, righe ariose
    static let testoClaude = Font.system(.body)
}
extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(red: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}

struct Radice: View {
    @EnvironmentObject private var collegamento: Collegamento
    @EnvironmentObject private var voce: VoceChiamata
    @ObservedObject private var richiesta = RichiestaVoce.condivisa
    @State private var impostazioni = false

    // La richiesta arrivata da «Parla con Claude»: si aspetta il collegamento (al massimo 20 secondi), poi si parte.
    private func parla() async {
        guard let quando = richiesta.chiesta, Date().timeIntervalSince(quando) < 30, !voce.attiva else { return }
        var sessioni: [InfoSessione] { Filtro.remote.applica(collegamento.archivio.sessioni) }
        for _ in 0..<40 {
            if collegamento.pronto, !sessioni.isEmpty { break }
            try? await Task.sleep(nanoseconds: 500_000_000)
            if Task.isCancelled { return }
        }
        let ultima = UserDefaults.standard.string(forKey: RichiestaVoce.chiaveUltima)
        guard collegamento.pronto, let s = sessioni.first(where: { $0.id == ultima }) ?? sessioni.max(by: { $0.data < $1.data }) else { return }
        collegamento.apri(s.id)
        UserDefaults.standard.set(s.id, forKey: RichiestaVoce.chiaveUltima)
        await voce.avvia(indirizzoChat: collegamento.indirizzo, chiave: Collegamento.fonteChiave())
    }

    var body: some View {
        NavigationStack {
            ElencoSessioni(impostazioni: $impostazioni)
                .navigationDestination(isPresented: Binding(get: { collegamento.archivio.aperta != nil },
                                                            set: { if !$0 { collegamento.chiudiSessione() } })) {
                    SchermataSessione()
                }
        }
        .sheet(isPresented: $impostazioni) { Impostazioni() }
        .task(id: richiesta.chiesta) { await parla() }
        .onAppear { collegamento.avvia(); if !collegamento.haChiave { impostazioni = true } }
    }
}

// --- elenco delle sessioni -------------------------------------------------------------------------------------------
struct ElencoSessioni: View {
    @EnvironmentObject private var collegamento: Collegamento
    @EnvironmentObject private var voceElenco: VoceChiamata
    @Binding var impostazioni: Bool
    @State private var cerca = ""
    @State private var cercando = false
    @State private var nuova = false
    @AppStorage("filtro") private var filtro: Filtro = .remote
    @FocusState private var campoCerca: Bool

    private var sessioni: [InfoSessione] {
        let tutte = filtro.applica(collegamento.archivio.sessioni)
        let q = cerca.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? tutte : tutte.filter { $0.titolo.localizedCaseInsensitiveContains(q) || $0.progetto.localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Text("Dispositivi").font(.subheadline).foregroundStyle(Tema.tenue).padding(.top, 8).padding(.bottom, 10)
                Dispositivo()
                Text("Sessioni").font(.subheadline).foregroundStyle(Tema.tenue).padding(.top, 26).padding(.bottom, 4)
                if cercando {
                    HStack {
                        Image(systemName: "magnifyingglass").foregroundStyle(Tema.tenue)
                        TextField("Cerca nelle sessioni", text: $cerca).focused($campoCerca).submitLabel(.search)
                        if !cerca.isEmpty { Button { cerca = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Tema.tenue) } }
                    }
                    .padding(10).background(Tema.superficie, in: RoundedRectangle(cornerRadius: 12)).padding(.vertical, 8)
                }
                if sessioni.isEmpty { Vuoto() }
                ForEach(sessioni) { s in
                    Button { collegamento.apri(s.id) } label: { RigaSessione(sessione: s) }.buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 18).padding(.bottom, 90)
        }
        .refreshable { collegamento.aggiornaElenco(); try? await Task.sleep(nanoseconds: 700_000_000) }
        // Finché l'elenco è sullo schermo si aggiorna da solo, così il cerchietto segue il lavoro sul Mac.
        .task { while !Task.isCancelled { try? await Task.sleep(nanoseconds: 10_000_000_000); collegamento.aggiornaElenco() } }
        .background(Tema.fondo.ignoresSafeArea())
        // La chiamata partita da qui si vede e si chiude da qui, sopra i tasti in basso.
        .overlay(alignment: .bottom) { if voceElenco.fase != .spenta { PannelloVoce().padding(.bottom, 62) } }
        .overlay(alignment: .bottom) {
            HStack {
                Button { withAnimation { cercando.toggle() }; if cercando { campoCerca = true } else { cerca = "" } } label: {
                    Image(systemName: cercando ? "xmark" : "magnifyingglass").font(.system(size: 17, weight: .medium))
                        .frame(width: 48, height: 48).background(.regularMaterial, in: Circle())
                }
                .accessibilityLabel(cercando ? "Chiudi la ricerca" : "Cerca")
                Spacer()
                Button { nuova = true } label: {
                    Label("Nuova sessione", systemImage: "plus").font(.body.weight(.medium))
                        .padding(.horizontal, 18).frame(height: 48)
                        .foregroundStyle(Tema.suPulsante).background(Tema.pulsante, in: Capsule())
                }
                .disabled(collegamento.archivio.cartelle.isEmpty)
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 18).padding(.bottom, 6)
        }
        .navigationTitle("Code").navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Tema.fondo, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button { impostazioni = true } label: { Image(systemName: "gearshape") }.accessibilityLabel("Impostazioni")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Picker("Sessioni da mostrare", selection: $filtro) {
                        ForEach(Filtro.allCases) { Text($0.nome).tag($0) }
                    }
                    Button { collegamento.aggiornaElenco() } label: { Label("Aggiorna", systemImage: "arrow.clockwise") }
                        .disabled(!collegamento.pronto)
                } label: { Image(systemName: "line.3.horizontal.decrease") }
                .accessibilityLabel("Filtro")
            }
        }
        .sheet(isPresented: $nuova) { NuovaSessione() }
    }
}

struct Dispositivo: View {
    @EnvironmentObject private var collegamento: Collegamento
    @EnvironmentObject private var voce: VoceChiamata
    // Per una chiamata fatta da qui, fuori da una sessione: la sessione si sceglie a voce («passa a Robottino»), e
    // prende i permessi, il modello e l'impegno scelti qui.
    @AppStorage("voceModo") private var modo = "default"
    @AppStorage("voceModello") private var modello = Scelte.modelloBase
    @AppStorage("voceImpegno") private var impegno = Scelte.impegnoBase
    @State private var chiediSenzaChiedere = false
    var body: some View {
        let mac = collegamento.archivio.mac
        let acceso = collegamento.linea == .collegata && mac.collegato
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Circle().fill(acceso ? Color.green : Tema.tenue).frame(width: 8, height: 8)
                // Solo «Mac collegato» col pallino verde: il nome tecnico del Mac non serve (scelta dell'utente).
                Text(acceso ? "Mac collegato" : "Mac").font(.subheadline)
            }
            .padding(.horizontal, 14).padding(.vertical, 9)
            .background(Tema.superficie, in: Capsule()).overlay(Capsule().stroke(Tema.bordo))
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .trailing) {
                if acceso {
                    HStack(spacing: 6) {
                        Menu {
                            Picker("Permessi", selection: Binding(get: { modo }, set: { if $0 == Scelte.senzaChiedere { chiediSenzaChiedere = true } else { modo = $0 } })) {
                                ForEach(Scelte.modi) { m in Label(m.nome, systemImage: m.icona).tag(m.id) }
                            }
                        } label: { Pastiglia(icona: Scelte.modo(modo).icona, testo: "", accesa: modo != "default") }
                        .accessibilityLabel("Permessi della chiamata: " + Scelte.modo(modo).nome)
                        Menu {
                            Picker("Modello", selection: $modello) { ForEach(Scelte.modelli) { m in Text(m.nome).tag(m.id) } }
                            Picker("Impegno", selection: $impegno) { ForEach(Scelte.impegni) { m in Text("Impegno " + m.nome.lowercased()).tag(m.id) } }
                        } label: { Pastiglia(icona: nil, testo: Scelte.modello(modello).breve + " · " + Scelte.impegno(impegno).breve, accesa: false) }
                        .accessibilityLabel("Modello della chiamata")
                        Button {
                            if voce.attiva { voce.chiudi() }
                            else { Task { await voce.avvia(indirizzoChat: collegamento.indirizzo, chiave: Collegamento.fonteChiave(), scelte: ["modo": modo == "default" ? "" : modo, "modello": modello, "impegno": impegno]) } }
                        } label: {
                            // Grande e pieno: è il tasto principale di questa riga (utente: «un po' più grande, visibile»).
                            Image(systemName: voce.attiva ? "phone.down.fill" : "phone.fill").font(.system(size: 21, weight: .semibold))
                                .frame(width: 48, height: 48).foregroundStyle(.white).background(voce.attiva ? Color.red : Tema.arancio, in: Circle())
                                .shadow(color: .black.opacity(0.18), radius: 3, y: 1)
                        }
                        .disabled(!collegamento.haChiave)
                        .accessibilityLabel(voce.attiva ? "Chiudi la chiamata" : "Parla con Claude Code")
                    }
                    .accessibilityElement(children: .contain)
                }
            }
            .confirmationDialog("Ignora i permessi", isPresented: $chiediSenzaChiedere, titleVisibility: .visible) {
                Button("Attiva", role: .destructive) { modo = Scelte.senzaChiedere }
                Button("Annulla", role: .cancel) {}
            } message: { Text(Scelte.avvisoSenzaChiedere) }
            // La riga sotto resta solo quando c'è qualcosa da dire (non collegato, errore, manca la chiave).
            if !acceso { Text(statoLinea).font(.footnote).foregroundStyle(coloreLinea) }
        }
        .accessibilityElement(children: .contain)
    }
    private var statoLinea: String {
        switch collegamento.linea {
        case .mancaChiave: return "Manca la chiave: aprila dalle impostazioni"
        case .collegando: return "Mi collego…"
        case .spenta: return "Non collegato"
        case .errore(let m): return m
        case .collegata: return collegamento.archivio.mac.collegato ? "Mac collegato" : "Il Mac non è collegato: accendi ClaudeVoce sul Mac (npm run agente)"
        }
    }
    private var coloreLinea: Color {
        switch collegamento.linea {
        case .collegata: return collegamento.archivio.mac.collegato ? Tema.tenue : .orange
        case .errore: return .red
        default: return Tema.tenue
        }
    }
}

struct Vuoto: View {
    @EnvironmentObject private var collegamento: Collegamento
    var body: some View {
        HStack(spacing: 10) {
            if collegamento.pronto && !collegamento.archivio.elencoCaricato { ProgressView(); Text("Carico le sessioni del Mac…") }
            else if collegamento.pronto { Text("Nessuna sessione trovata.") }
            else { Text("Le sessioni compaiono quando il Mac è collegato.") }
        }
        .font(.callout).foregroundStyle(Tema.tenue).padding(.vertical, 20)
    }
}

struct RigaSessione: View {
    @EnvironmentObject private var collegamento: Collegamento
    let sessione: InfoSessione

    var body: some View {
        let attesa = sessione.attesa || (collegamento.archivio.chat[sessione.id]?.permessoAperto ?? false)
        let lavora = sessione.lavora || sessione.alMac || (collegamento.archivio.chat[sessione.id]?.lavora ?? false)
        HStack(alignment: .top, spacing: 14) {
            Group {
                if lavora && !attesa { CerchioCheGira(misura: 13) }
                else { Circle().stroke(Tema.tenue, lineWidth: 1.3).frame(width: 13, height: 13) }
            }
            .frame(width: 18, height: 22)
            VStack(alignment: .leading, spacing: 3) {
                // Come nell'app Claude: titolo pieno solo per le sessioni accese o in movimento
                Text(sessione.titolo).font(.body).lineLimit(1)
                    .foregroundStyle(sessione.attiva || lavora || attesa ? Color.primary : Color.primary.opacity(0.62))
                HStack(spacing: 5) {
                    Text((attesa ? "In attesa del tuo intervento · " : "") + Protocollo.tempo(sessione.data) + (sessione.alMac && !attesa ? (sessione.passo.map { " · " + $0 } ?? "") : ""))
                        .lineLimit(1)
                    Image(systemName: "laptopcomputer").foregroundStyle(sessione.attiva ? Color.green : Tema.tenue)
                    if sessione.telefono { Image(systemName: "iphone") }
                }
                .font(.footnote).foregroundStyle(Tema.tenue)
            }
            Spacer(minLength: 8)
            if attesa { Circle().fill(Color.blue).frame(width: 8, height: 8).padding(.top, 8) }
        }
        .padding(.vertical, 12)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct NuovaSessione: View {
    @EnvironmentObject private var collegamento: Collegamento
    @Environment(\.dismiss) private var chiudi
    var body: some View {
        NavigationStack {
            List(collegamento.archivio.cartelle, id: \.self) { c in
                Button {
                    collegamento.nuovaSessione(cartella: c)
                    chiudi()
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Label((c as NSString).lastPathComponent, systemImage: "folder").foregroundStyle(.primary)
                        Text(c.replacingOccurrences(of: NSHomeDirectory(), with: "~")).font(.caption).foregroundStyle(Tema.tenue).lineLimit(1)
                    }
                }
            }
            .navigationTitle("In quale progetto?").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Annulla") { chiudi() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

// --- una sessione ------------------------------------------------------------------------------------------------------
struct SchermataSessione: View {
    @EnvironmentObject private var collegamento: Collegamento
    @EnvironmentObject private var voce: VoceChiamata
    @State private var bozza = ""
    @State private var chiediMac = false
    @FocusState private var scrivendo: Bool

    private var chiave: String { collegamento.archivio.aperta ?? "" }
    private var chat: Chat { collegamento.chatAperta ?? Chat() }
    private var info: InfoSessione? { collegamento.archivio.info(chiave) }
    private var nuova: Bool { !Protocollo.eUnaSessione(chiave) }
    private var titolo: String { info?.titolo ?? (nuova ? "Nuova sessione" : "Sessione") }
    private var alMac: Bool { info?.alMac ?? false }
    private var progetto: String { info?.progetto ?? (chat.cartella.map { ($0 as NSString).lastPathComponent } ?? "") }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { lettore in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        if chat.altrePrima {
                            Button("Carica i messaggi precedenti") { collegamento.caricaPrecedenti() }
                                .font(.footnote).frame(maxWidth: .infinity)
                        }
                        if !chat.caricata && !nuova {
                            HStack(spacing: 8) { ProgressView(); Text("Carico la cronologia…") }.font(.footnote).foregroundStyle(Tema.tenue).frame(maxWidth: .infinity).padding(.top, 30)
                        }
                        if nuova && chat.elementi.isEmpty {
                            Text("Scrivi il primo messaggio: la sessione parte sul Mac, nel progetto \(progetto).")
                                .font(.callout).foregroundStyle(Tema.tenue).frame(maxWidth: .infinity).padding(.top, 40).multilineTextAlignment(.center)
                        }
                        ForEach(chat.elementi) { e in Riga(elemento: e).id(e.id) }
                        if chat.lavora || alMac { AlLavoro(sulMac: !chat.lavora, passo: chat.lavora ? nil : info?.passo).id("al-lavoro") }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 12)
                }
                .scrollDismissesKeyboard(.interactively)
                .defaultScrollAnchor(.bottom)
                .onChange(of: chat.elementi.last?.id) { _, ultimo in if let ultimo { withAnimation { lettore.scrollTo(ultimo, anchor: .bottom) } } }
                .onChange(of: chat.lavora) { _, lavora in if lavora { withAnimation { lettore.scrollTo("al-lavoro", anchor: .bottom) } } }
            }
            if voce.fase != .spenta { PannelloVoce() }
            Compositore(bozza: $bozza, scrivendo: $scrivendo, lavora: chat.lavora, nuova: nuova)
        }
        .background(Tema.fondo.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Tema.fondo, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                // Solo il nome della sessione. Il nome della cartella sotto confondeva (una sessione può lavorare a un
                // progetto diverso dalla cartella in cui è nata); resta solo per una sessione nuova, che non ha ancora un nome.
                VStack(spacing: 0) {
                    Text(titolo).font(.subheadline.weight(.semibold)).lineLimit(1)
                    if nuova, !progetto.isEmpty { Text(progetto).font(.caption2).foregroundStyle(Tema.tenue) }
                }
            }
            // «Continua sul Mac» compare solo quando serve: di solito il telefono scrive nella stessa sessione del Mac e
            // non c'è niente da passare. Serve per una sessione nata dal telefono, o quando si è dovuta fare una copia.
            // Come nell'app Claude: il cerchietto che gira in alto finché Claude lavora. Senza lo sfondo tondo grigio che
            // iOS mette dietro ai tasti della barra: non è un tasto (segnalato dall'utente).
            if chat.lavora || alMac { SenzaSfondo { CerchioCheGira(misura: 20, spessore: 2.2) } }
            if !nuova, info?.daPassare == true {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { chiediMac = true } label: {
                        if collegamento.passando { ProgressView().controlSize(.small) } else { Image(systemName: "laptopcomputer.and.arrow.down") }
                    }
                    .accessibilityLabel("Continua sul Mac")
                    .disabled(!collegamento.pronto || collegamento.passando || chat.lavora)
                }
            }
        }
        // Mentre Claude lavora a questa sessione sul Mac la chat si rilegge ogni 5 secondi; una volta in più alla fine.
        .task(id: chiave) {
            var prima = false
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                let ora = collegamento.archivio.info(chiave)?.alMac ?? false
                if ora || prima { collegamento.seguiDalMac() } else { collegamento.aggiornaElenco() }
                prima = ora
            }
        }
        // Il tasto da solo non si capisce: prima di aprire si spiega che cosa fa.
        .confirmationDialog("Continua sul Mac", isPresented: $chiediMac, titleVisibility: .visible) {
            Button("Apri sul Mac") { collegamento.continuaSulMac() }
            Button("Annulla", role: .cancel) {}
        } message: {
            Text("Questa conversazione nell’app Claude sul Mac non c’è ancora. Con «Apri sul Mac» l’app Claude la apre, con tutto quello che hai scritto dal telefono, e da lì continui.")
        }
    }
}

// Una voce della barra in alto senza lo sfondo tondo dei tasti (da iOS 26 la barra lo mette dietro a ogni voce).
struct SenzaSfondo<Contenuto: View>: ToolbarContent {
    @ViewBuilder var contenuto: () -> Contenuto
    var body: some ToolbarContent {
        if #available(iOS 26.0, *) { ToolbarItem(placement: .topBarTrailing) { contenuto() }.sharedBackgroundVisibility(.hidden) }
        else { ToolbarItem(placement: .topBarTrailing) { contenuto() } }
    }
}

// Il cerchietto dell'app Claude: un anello tenue con un arco azzurro che gira, finché Claude lavora.
// L'angolo viene dall'orologio, non da un'animazione avviata alla comparsa: nelle righe dell'elenco, che si
// ridisegnano a ogni aggiornamento, quell'animazione restava ferma (segnalato dall'utente).
struct CerchioCheGira: View {
    var misura: CGFloat = 14
    var spessore: CGFloat = 1.6
    var body: some View {
        TimelineView(.animation) { momento in
            let angolo = momento.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.9) / 0.9 * 360
            ZStack {
                Circle().stroke(Tema.tenue.opacity(0.35), lineWidth: spessore)
                Circle().trim(from: 0, to: 0.28)
                    .stroke(Color(red: 0.36, green: 0.62, blue: 0.96), style: StrokeStyle(lineWidth: spessore, lineCap: .round))
                    .rotationEffect(.degrees(angolo))
            }
        }
        .frame(width: misura, height: misura)
        .accessibilityLabel("Claude sta lavorando")
    }
}

struct AlLavoro: View {
    var sulMac = false
    var passo: String? = nil     // che cosa sta facendo sul Mac, quando si sa
    @State private var giro = false
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "asterisk").font(.system(size: 18, weight: .bold)).foregroundStyle(Tema.arancio)
                .rotationEffect(.degrees(giro ? 360 : 0))
                .animation(.linear(duration: 2.4).repeatForever(autoreverses: false), value: giro)
            Text(sulMac ? (passo.map { "Sul Mac: " + $0 } ?? "Claude sta lavorando sul Mac…") : "Claude sta lavorando…").font(.footnote).foregroundStyle(Tema.tenue).lineLimit(2)
        }
        .onAppear { giro = true }
        .accessibilityElement(children: .combine)
    }
}

struct Compositore: View {
    @EnvironmentObject private var collegamento: Collegamento
    @EnvironmentObject private var voce: VoceChiamata
    @Binding var bozza: String
    var scrivendo: FocusState<Bool>.Binding
    let lavora: Bool
    let nuova: Bool
    @State private var chiediSenzaChiedere = false

    var body: some View {
        let vuota = bozza.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        VStack(alignment: .leading, spacing: 10) {
            TextField(nuova ? "Scrivi a Claude…" : "Rispondi a Claude…", text: $bozza, axis: .vertical)
                .lineLimit(1...8).focused(scrivendo).accessibilityIdentifier("Scrivi a Claude")
            HStack(spacing: 10) {
                Button {
                    if voce.attiva { voce.chiudi() } else { scrivendo.wrappedValue = false; if let a = collegamento.archivio.aperta { UserDefaults.standard.set(a, forKey: RichiestaVoce.chiaveUltima) }; Task { await voce.avvia(indirizzoChat: collegamento.indirizzo, chiave: Collegamento.fonteChiave()) } }
                } label: {
                    Image(systemName: voce.attiva ? "phone.down.fill" : "waveform").font(.system(size: 16, weight: .semibold))
                        .frame(width: 34, height: 34).foregroundStyle(voce.attiva ? Color.white : .primary)
                        .background(voce.attiva ? Color.red : Tema.bolla, in: Circle())
                }
                .disabled(!collegamento.haChiave || nuova)
                .accessibilityLabel(voce.attiva ? "Chiudi la chiamata" : "Parla")
                // Come nell'app Claude del Mac: la modalità dei permessi e il modello di questa sessione.
                let scelta = collegamento.sceltaAperta
                Menu {
                    Picker("Permessi", selection: Binding(get: { scelta.modo }, set: { if $0 == Scelte.senzaChiedere { chiediSenzaChiedere = true } else { collegamento.imposta(modo: $0) } })) {
                        ForEach(Scelte.modi) { m in Label(m.nome, systemImage: m.icona).tag(m.id) }
                    }
                } label: { Pastiglia(icona: Scelte.modo(scelta.modo).icona, testo: Scelte.modo(scelta.modo).breve, accesa: scelta.modo != "default") }
                .disabled(collegamento.impostando || (!nuova && !collegamento.pronto))
                .accessibilityLabel("Permessi: " + Scelte.modo(scelta.modo).nome)
                .confirmationDialog("Ignora i permessi", isPresented: $chiediSenzaChiedere, titleVisibility: .visible) {
                    Button("Attiva", role: .destructive) { collegamento.imposta(modo: Scelte.senzaChiedere) }
                    Button("Annulla", role: .cancel) {}
                } message: { Text(Scelte.avvisoSenzaChiedere) }
                Menu {
                    Picker("Modello", selection: Binding(get: { scelta.modello }, set: { collegamento.imposta(modello: $0) })) {
                        ForEach(Scelte.modelli) { m in Text(m.nome).tag(m.id) }
                    }
                    // L'impegno: quanto ragiona il modello prima di rispondere (più alto = più lento e più accurato).
                    Picker("Impegno", selection: Binding(get: { scelta.impegno }, set: { collegamento.imposta(impegno: $0) })) {
                        ForEach(Scelte.impegni) { m in Text("Impegno " + m.nome.lowercased()).tag(m.id) }
                    }
                } label: { Pastiglia(icona: nil, testo: Scelte.modello(scelta.modello).breve + " · " + Scelte.impegno(scelta.impegno).breve, accesa: false) }
                .disabled(collegamento.impostando || (!nuova && !collegamento.pronto))
                .accessibilityLabel("Modello: " + Scelte.modello(scelta.modello).nome + (scelta.impegno.isEmpty ? "" : ", impegno " + Scelte.impegno(scelta.impegno).nome.lowercased()))
                Spacer(minLength: 4)
                if lavora && vuota {
                    Button { collegamento.interrompi() } label: {
                        Image(systemName: "stop.fill").font(.system(size: 13, weight: .bold)).frame(width: 34, height: 34)
                            .foregroundStyle(Tema.suPulsante).background(Tema.pulsante, in: Circle())
                    }
                    .accessibilityLabel("Interrompi")
                } else {
                    Button { collegamento.manda(bozza); bozza = "" } label: {
                        Image(systemName: "arrow.up").font(.system(size: 16, weight: .bold)).frame(width: 34, height: 34)
                            .foregroundStyle(.white).background(vuota || !collegamento.pronto ? Tema.tenue.opacity(0.45) : Tema.arancio, in: Circle())
                    }
                    .disabled(vuota || !collegamento.pronto)
                    .accessibilityLabel("Invia")
                }
            }
        }
        .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 10)
        .background(Tema.superficie, in: RoundedRectangle(cornerRadius: 24))
        .overlay(RoundedRectangle(cornerRadius: 24).stroke(Tema.bordo))
        .padding(.horizontal, 10).padding(.bottom, 6).padding(.top, 4)
    }
}

// Le due scelte sotto il testo (permessi e modello): una pastiglia piccola, come nell'app Claude.
struct Pastiglia: View {
    let icona: String?
    let testo: String
    let accesa: Bool
    var body: some View {
        HStack(spacing: 4) {
            if let icona { Image(systemName: icona).font(.system(size: 11, weight: .semibold)) }
            if !testo.isEmpty { Text(testo).font(.footnote.weight(.medium)).lineLimit(1) }
        }
        .padding(.horizontal, 10).frame(height: 34)
        .foregroundStyle(accesa ? Tema.arancio : Color.primary)
        .background(Tema.bolla, in: Capsule())
    }
}

struct PannelloVoce: View {
    @EnvironmentObject private var voce: VoceChiamata

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: icona).foregroundStyle(colore).symbolEffect(.pulse, isActive: voce.fase == .parla || voce.fase == .apertura)
                Text(titolo).font(.subheadline.bold())
                Spacer()
                if voce.attiva { Text(String(format: "%d:%02d", voce.secondi / 60, voce.secondi % 60)).font(.footnote.monospacedDigit()).foregroundStyle(Tema.tenue) }
            }
            if voce.delega { Label("Passo la richiesta a Claude Code…", systemImage: "arrow.right.circle").font(.footnote).foregroundStyle(Tema.tenue) }
            // Nessun sottotitolo durante la chiamata, né dell'utente né della voce (scelta dell'utente).
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(Tema.superficie, in: RoundedRectangle(cornerRadius: 16)).padding(.horizontal, 10)
        .accessibilityElement(children: .combine)
    }
    private var titolo: String {
        switch voce.fase {
        case .apertura: return "Mi collego alla voce…"
        case .ascolto: return "Ti ascolto"
        case .parla: return "ClaudeVoce parla"
        case .chiusa(let m): return m
        case .spenta: return ""
        }
    }
    private var icona: String { if case .chiusa = voce.fase { return "phone.down.fill" }; return "waveform" }
    private var colore: Color { if case .chiusa = voce.fase { return Tema.tenue }; return Tema.arancio }
}

struct Riga: View {
    let elemento: Elemento
    @State private var aperto = false

    var body: some View {
        switch elemento.tipo {
        case .domanda:
            VStack(alignment: .trailing, spacing: 4) {
                Text(elemento.testo).textSelection(.enabled).padding(.horizontal, 14).padding(.vertical, 10)
                    .background(Tema.bolla, in: RoundedRectangle(cornerRadius: 18))
                if let stato = statoDomanda {
                    HStack(spacing: 4) {
                        if elemento.aVoce == true { Image(systemName: "waveform") }
                        Text(stato)
                    }.font(.caption2).foregroundStyle(statoRosso ? .red : Tema.tenue)
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 44)
        case .risposta:
            Text(Self.markdown(elemento.testo)).font(Tema.testoClaude).lineSpacing(5).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .strumento:
            let righe = elemento.testo.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
            VStack(alignment: .leading, spacing: 4) {
                Button { withAnimation(.snappy) { aperto.toggle() } } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "wrench.and.screwdriver").font(.caption)
                        Text(righe.first ?? "").lineLimit(1)
                        if righe.count > 1 { Text("+\(righe.count - 1)").foregroundStyle(Tema.tenue) }
                        Image(systemName: aperto ? "chevron.up" : "chevron.down").font(.caption2)
                    }
                    .font(.footnote).foregroundStyle(Tema.tenue)
                }
                .buttonStyle(.plain)
                if aperto && righe.count > 1 {
                    Text(righe.dropFirst().joined(separator: "\n")).font(.system(.caption, design: .monospaced)).foregroundStyle(Tema.tenue).padding(.leading, 22)
                }
            }
        case .permesso:
            Permesso(elemento: elemento)
        case .avviso:
            Label(elemento.testo, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange)
        }
    }
    // I messaggi della cronologia non hanno stato; quelli mandati da qui sì (mai un «consegnato» finto).
    private var statoDomanda: String? {
        if elemento.aVoce == true { return "detto a voce" }
        switch elemento.stato {
        case .inViaggio: return "in viaggio…"
        case .nonConsegnato(let m): return "non consegnato: " + m
        default: return nil
        }
    }
    private var statoRosso: Bool { if case .nonConsegnato = elemento.stato { return true }; return false }
    static func markdown(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
    }
}

struct Permesso: View {
    @EnvironmentObject private var collegamento: Collegamento
    let elemento: Elemento
    @State private var dettagli = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "hand.raised").foregroundStyle(Tema.arancio)
                Text("Claude vuole usare " + (elemento.strumento ?? "uno strumento")).font(.subheadline.weight(.semibold))
            }
            if !elemento.testo.isEmpty { Text(elemento.testo).font(.callout) }
            if let a = elemento.anteprima, !a.isEmpty {
                Text(a).font(.system(.caption, design: .monospaced)).lineLimit(dettagli ? nil : 5).textSelection(.enabled)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Tema.bolla, in: RoundedRectangle(cornerRadius: 10))
                    .onTapGesture { dettagli.toggle() }
            }
            switch elemento.stato {
            case .aperto:
                HStack(spacing: 10) {
                    Button { collegamento.rispondi(permesso: id, si: false) } label: { Text("Nega").frame(maxWidth: .infinity).frame(height: 40) }
                        .foregroundStyle(.primary).background(Tema.bolla, in: RoundedRectangle(cornerRadius: 12))
                    Button { collegamento.rispondi(permesso: id, si: true) } label: { Text("Consenti").fontWeight(.semibold).frame(maxWidth: .infinity).frame(height: 40) }
                        .foregroundStyle(Tema.suPulsante).background(Tema.pulsante, in: RoundedRectangle(cornerRadius: 12))
                }
                .disabled(collegamento.linea != .collegata)
            case .sceltaInviata(let si): Text(si ? "Consenti inviato, attendo il Mac…" : "Nega inviato, attendo il Mac…").font(.caption).foregroundStyle(Tema.tenue)
            case .chiuso(let si): Label(si ? "Permesso dato" : "Permesso negato", systemImage: si ? "checkmark.circle" : "xmark.circle").font(.caption.bold()).foregroundStyle(si ? .green : .red)
            case .rifiutato(let m): Text(m).font(.caption).foregroundStyle(Tema.tenue)
            default: EmptyView()
            }
        }
        .padding(14)
        .background(Tema.superficie, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(Tema.bordo))
    }
    private var id: String { String(elemento.id.dropFirst(2)) }
}

struct Impostazioni: View {
    @EnvironmentObject private var collegamento: Collegamento
    @Environment(\.dismiss) private var chiudi
    @State private var chiave = ""
    @State private var esito = ""
    @State private var conferma = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField("Incolla la chiave dell’app", text: $chiave)
                    Button("Salva la chiave") {
                        esito = collegamento.salvaChiave(chiave) ? "Chiave salvata nel Portachiavi" : "Chiave non valida (almeno 32 caratteri)"
                        chiave = ""
                    }.disabled(chiave.isEmpty)
                    if !esito.isEmpty { Text(esito).font(.footnote).foregroundStyle(.secondary) }
                } header: { Text("Chiave") } footer: {
                    Text(collegamento.haChiave ? "Una chiave è già salvata. Incollane un’altra solo per sostituirla." : "La chiave è nel file private/app-token di ClaudeVoce sul Mac. Di solito la copia lo script di installazione: non serve incollarla.")
                }
                Section {
                    NavigationLink { ElencoVoci(indirizzo: collegamento.indirizzo, chiave: Collegamento.fonteChiave()) } label: { Label("Voce", systemImage: "waveform") }
                } footer: { Text("Di base Sami di ElevenLabs; in alternativa gpt-live-1 di OpenAI. Vale anche per l’Apple Watch, dalla chiamata successiva.") }
                Section("Servizio") {
                    TextField("Indirizzo", text: $collegamento.indirizzo).textInputAutocapitalization(.never).autocorrectionDisabled().font(.footnote)
                    Button("Ricollega") { collegamento.riavvia() }
                }
                // Versione e numero di build, per sapere quale build di TestFlight c'è sul telefono (utente, 23 dicembre 2026).
                Section("App") {
                    LabeledContent("Versione", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—")
                    LabeledContent("Build", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "—")
                }
                Section {
                    Button("Cancella i dati su questo iPhone", role: .destructive) { conferma = true }
                } footer: { Text("Toglie dal telefono l’elenco e le chat salvate. Le sessioni restano sul Mac e si ricaricano.") }
            }
            .navigationTitle("Impostazioni").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Fine") { chiudi() } } }
            .confirmationDialog("Cancellare i dati su questo iPhone?", isPresented: $conferma) { Button("Cancella", role: .destructive) { collegamento.cancellaStorico() } }
        }
    }
}
