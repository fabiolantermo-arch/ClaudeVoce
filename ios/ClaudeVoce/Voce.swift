import AVFoundation
import Foundation

// La chiamata vocale con gpt-live-1, attraverso il Worker (/api/voce): microfono a 24 kHz verso il servizio, voce di
// risposta dall'altoparlante, sottotitoli. La chiave OpenAI resta nel Worker: l'app usa solo la sua chiave.
// Le regole (cosa arriva, cosa si manda) stanno in Conversazione.swift (VoceProtocollo), provate sul Mac.
@MainActor
final class VoceChiamata: ObservableObject {
    enum Fase: Equatable { case spenta, apertura, ascolto, parla, chiusa(String) }

    @Published private(set) var fase: Fase = .spenta
    @Published private(set) var sottotitoli = Sottotitoli()
    @Published private(set) var secondi = 0
    @Published private(set) var delega = false

    private var socket: URLSessionWebSocketTask?
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var formatoUscita: AVAudioFormat?
    private var osservatore: NSObjectProtocol?
    private var orologio: Task<Void, Never>?
    private var rilascio: Task<Void, Never>?     // i nuovi tentativi di rilasciare l'audio, se iOS rifiuta il primo
    private var giro = UUID()
    private var riproduzione = UUID()
    private var inCoda = 0
    private var microfono = Data()
    private let pezzo = VoceProtocollo.campionamento / 10 * 2   // 100 ms di PCM16

    var attiva: Bool { switch fase { case .spenta, .chiusa: return false; default: return true } }

    // All'avvio l'app non deve risultare «in chiamata», nemmeno per un residuo dell'avvio precedente.
    init() { rilasciaAudio() }

    // scelte: per una chiamata partita dall'elenco, permessi, modello e impegno della sessione che si sceglierà a voce.
    func avvia(indirizzoChat: String, chiave: String, scelte: [String: String] = [:]) async {
        guard !attiva else { return }
        guard let base = VoceProtocollo.indirizzo(daChat: indirizzoChat), var parti = URLComponents(url: base, resolvingAgainstBaseURL: false) else { fase = .chiusa("Indirizzo del servizio non valido."); return }
        let voci = scelte.filter { !$0.value.isEmpty }.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        if !voci.isEmpty { parti.queryItems = voci }
        guard let url = parti.url else { fase = .chiusa("Indirizzo del servizio non valido."); return }
        guard !chiave.isEmpty else { fase = .chiusa("Manca la chiave dell’app."); return }
        fase = .apertura; sottotitoli = Sottotitoli(); secondi = 0; delega = false
        guard await AVAudioApplication.requestRecordPermission() else { fase = .chiusa("Serve il permesso del microfono: Impostazioni › ClaudeVoce › Microfono."); return }
        let mio = UUID(); giro = mio
        var richiesta = URLRequest(url: url)
        richiesta.setValue("Bearer " + chiave, forHTTPHeaderField: "Authorization")
        let s = URLSession.shared.webSocketTask(with: richiesta)
        socket = s
        s.resume()
        ricevi(s, giro: mio)
    }

    func chiudi() {
        guard attiva else { return }
        socket?.send(.string(VoceProtocollo.fine)) { _ in }
        ferma(motivo: "fine")
    }

    private func ricevi(_ s: URLSessionWebSocketTask, giro mio: UUID) {
        s.receive { [weak self] risultato in
            Task { @MainActor in
                guard let self, self.giro == mio else { return }
                switch risultato {
                case .success(.string(let testo)):
                    if let i = VoceProtocollo.leggi(testo) { self.gestisci(i) }
                    if self.giro == mio { self.ricevi(s, giro: mio) }
                case .success:
                    self.ricevi(s, giro: mio)
                case .failure:
                    let http = (s.response as? HTTPURLResponse)?.statusCode
                    let motivo = s.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                    self.ferma(motivo: http == 503 ? "voce_non_configurata" : http == 401 ? "Chiave non accettata" : motivo.isEmpty ? "collegamento perso" : motivo)
                }
            }
        }
    }

    private func gestisci(_ i: IngressoVoce) {
        switch i {
        case .pronta:
            do { try avviaAudio(); fase = .ascolto; avviaOrologio() }
            catch { ferma(motivo: "Audio dell’iPhone non disponibile: \(error.localizedDescription)") }
        case .audio(let pcm): suona(pcm)
        case .interrompi: interrompi()
        case .testoUtente, .testoVoce: sottotitoli.applica(i); if case .testoUtente = i { delega = false }
        case .delega: delega = true
        case .errore: break   // errori non definitivi di OpenAI: la chiamata continua
        case .chiusa(let motivo): ferma(motivo: motivo)
        }
    }

    private func avviaAudio() throws {
        guard engine == nil else { return }
        rilascio?.cancel(); rilascio = nil
        let sessione = AVAudioSession.sharedInstance()
        try sessione.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try sessione.setActive(true)
        let engine = AVAudioEngine(), player = AVAudioPlayerNode()
        do {
            // Elaborazione della voce: toglie l'eco dell'altoparlante dal microfono (si può interrompere la voce parlando).
            try engine.inputNode.setVoiceProcessingEnabled(true)
            let ingresso = engine.inputNode.outputFormat(forBus: 0)
            let rate = Double(VoceProtocollo.campionamento)
            guard ingresso.sampleRate > 0,
                  let pcm = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true),
                  let convertitore = AVAudioConverter(from: ingresso, to: pcm),
                  let uscita = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false) else { throw URLError(.cannotDecodeRawData) }
            engine.attach(player); engine.connect(player, to: engine.mainMixerNode, format: uscita)
            let mio = giro
            engine.inputNode.installTap(onBus: 0, bufferSize: 2048, format: ingresso) { [weak self] buffer, _ in
                let capacita = AVAudioFrameCount(Double(buffer.frameLength) * rate / ingresso.sampleRate + 64)
                guard let convertito = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: capacita) else { return }
                var dato = false, errore: NSError?
                convertitore.convert(to: convertito, error: &errore) { _, stato in
                    if dato { stato.pointee = .noDataNow; return nil }
                    dato = true; stato.pointee = .haveData; return buffer
                }
                guard errore == nil, let campioni = convertito.int16ChannelData?[0], convertito.frameLength > 0 else { return }
                let dati = Data(bytes: campioni, count: Int(convertito.frameLength) * 2)
                Task { @MainActor in guard let self, self.giro == mio else { return }; self.mandaMicrofono(dati) }
            }
            self.engine = engine; self.player = player; formatoUscita = uscita
            try engine.start(); player.play()
            // iOS ferma il motore quando cambia l'uscita (cuffie, altoparlante): lo si riavvia.
            osservatore = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.giro == mio, let engine = self.engine, let player = self.player else { return }
                    engine.stop(); engine.connect(player, to: engine.mainMixerNode, format: self.formatoUscita); engine.connect(engine.mainMixerNode, to: engine.outputNode, format: nil)
                    self.riproduzione = UUID(); self.inCoda = 0
                    do { try engine.start(); player.play() } catch { self.ferma(motivo: "Audio dell’iPhone interrotto.") }
                }
            }
        } catch {
            engine.inputNode.removeTap(onBus: 0); engine.stop(); try? engine.inputNode.setVoiceProcessingEnabled(false)
            self.engine = nil; self.player = nil; formatoUscita = nil
            rilasciaAudio(); throw error
        }
    }

    // Rilascia l'audio «da chiamata». Va fatto bene: se l'app resta registrata come app in chiamata (microfono e
    // Bluetooth vivavoce), l'auto mostra una chiamata aperta appena l'iPhone si collega, anche con l'app in sottofondo.
    // 1. Si torna subito alla categoria «ambiente»: niente microfono e niente vivavoce Bluetooth, qualunque cosa
    //    succeda dopo.
    // 2. Si spegne la sessione audio. iOS può rifiutare se l'audio non ha ancora finito di fermarsi: allora si riprova
    //    per qualche secondo, invece di ignorare il rifiuto.
    // Non fa niente se nel frattempo è partita un'altra chiamata. Si chiama a fine chiamata, quando l'app va in
    // sottofondo e all'avvio dell'app.
    func rilasciaAudio() {
        guard engine == nil else { return }
        rilascio?.cancel()
        let sessione = AVAudioSession.sharedInstance()
        try? sessione.setCategory(.ambient, mode: .default, options: [])
        if (try? sessione.setActive(false, options: .notifyOthersOnDeactivation)) != nil { rilascio = nil; return }
        rilascio = Task { @MainActor [weak self] in
            for _ in 0..<20 {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, !Task.isCancelled, self.engine == nil else { return }
                try? sessione.setCategory(.ambient, mode: .default, options: [])
                if (try? sessione.setActive(false, options: .notifyOthersOnDeactivation)) != nil { self.rilascio = nil; return }
            }
        }
    }

    private func mandaMicrofono(_ dati: Data) {
        microfono.append(dati)
        while microfono.count >= pezzo {
            socket?.send(.string(VoceProtocollo.audio(microfono.prefix(pezzo)))) { _ in }
            microfono.removeFirst(pezzo)
        }
    }

    private func suona(_ pcm: Data) {
        guard let player, let formatoUscita, pcm.count >= 2 else { return }
        if !player.isPlaying, engine?.isRunning == true { player.play() }
        let n = pcm.count / 2
        guard let buffer = AVAudioPCMBuffer(pcmFormat: formatoUscita, frameCapacity: AVAudioFrameCount(n)), let campioni = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = AVAudioFrameCount(n)
        pcm.withUnsafeBytes { raw in for i in 0..<n { campioni[i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) / 32768 } }
        inCoda += 1; fase = .parla
        let corrente = riproduzione
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.riproduzione == corrente else { return }
                self.inCoda = max(0, self.inCoda - 1)
                if self.inCoda == 0, self.fase == .parla { self.fase = .ascolto }
            }
        }
    }

    private func interrompi() {
        riproduzione = UUID(); inCoda = 0
        player?.stop(); player?.play()
        if fase == .parla { fase = .ascolto }
    }

    private func avviaOrologio() {
        orologio?.cancel(); let mio = giro
        orologio = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard let self, self.giro == mio else { return }
                self.secondi += 1
            }
        }
    }

    private func ferma(motivo: String) {
        giro = UUID(); riproduzione = UUID(); orologio?.cancel(); orologio = nil
        if let osservatore { NotificationCenter.default.removeObserver(osservatore) }; osservatore = nil
        socket?.cancel(with: .normalClosure, reason: nil); socket = nil
        // Prima si ferma tutto l'audio (riproduzione, microfono, elaborazione della voce), poi si rilascia la sessione.
        player?.stop()
        if let engine { engine.inputNode.removeTap(onBus: 0); engine.stop(); try? engine.inputNode.setVoiceProcessingEnabled(false) }
        engine = nil; player = nil; formatoUscita = nil; microfono = Data(); inCoda = 0; delega = false
        // Il riquadro della chiamata non deve restare aperto: se l'hai chiusa tu sparisce subito; se si è chiusa per
        // un altro motivo lo dice per qualche secondo e poi sparisce. L'ultima frase sentita si toglie in ogni caso.
        sottotitoli = Sottotitoli()
        if motivo == "fine" { fase = .spenta }
        else {
            let avviso = Fase.chiusa(VoceProtocollo.spiega(motivo)), mio = giro
            fase = avviso
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                guard let self, self.giro == mio, self.fase == avviso else { return }
                self.fase = .spenta
            }
        }
        rilasciaAudio()
    }
}
