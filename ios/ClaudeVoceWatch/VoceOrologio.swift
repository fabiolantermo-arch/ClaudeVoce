import AVFoundation
import Foundation

// La chiamata vocale dall'Apple Watch, con le stesse regole dell'iPhone (VoceProtocollo in Conversazione.swift).
// Differenze dell'orologio:
//  - prima si attiva l'audio, poi si apre il collegamento: watchOS permette un WebSocket solo mentre l'audio è attivo;
//  - la sessione di Claude Code in cui scrivere la dice la chiamata stessa (…/api/voce?sessione=…), perché l'orologio
//    non tiene aperto il collegamento della chat;
//  - la chiamata continua a polso abbassato (audio in sottofondo) e finisce quando la chiudi o dopo 15 minuti.
// A fine chiamata l'audio «da chiamata» si rilascia come sull'iPhone (categoria ambiente, spegnimento riprovato).
@MainActor
final class VoceOrologio: ObservableObject {
    enum Fase: Equatable { case spenta, apertura, ascolto, parla, chiusa(String) }

    @Published private(set) var fase: Fase = .spenta
    @Published private(set) var sottotitoli = Sottotitoli()
    @Published private(set) var secondi = 0
    @Published private(set) var delega = false
    @Published private(set) var sessione: String?          // la sessione della chiamata in corso

    private var socket: URLSessionWebSocketTask?
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var formatoUscita: AVAudioFormat?
    private var osservatore: NSObjectProtocol?
    private var orologio: Task<Void, Never>?
    private var rilascio: Task<Void, Never>?
    private var giro = UUID()
    private var riproduzione = UUID()
    private var inCoda = 0
    private var microfono = Data()
    // Se il collegamento dell'orologio cade a metà chiamata (succede: 2 dicembre 2026, chiamate chiuse da sole dopo un
    // minuto e mezzo), si riapre da solo fino a tre volte, senza ripetere il saluto. L'audio resta acceso.
    private var richiestaDiRiserva: URLRequest?
    private var riprove = 0
    private let pezzo = VoceProtocollo.campionamento / 10 * 2   // 100 ms di PCM16

    var attiva: Bool { switch fase { case .spenta, .chiusa: return false; default: return true } }

    func avvia(indirizzoChat: String, chiave: String, sessione: String) async {
        guard !attiva else { return }
        guard Protocollo.eUnaSessione(sessione), let base = VoceProtocollo.indirizzo(daChat: indirizzoChat),
              var parti = URLComponents(url: base, resolvingAgainstBaseURL: false) else { fase = .chiusa("Indirizzo del servizio non valido."); return }
        // benvenuto: appena pronta la voce saluta, così si capisce che sta ascoltando (sull'orologio non si guarda lo schermo).
        parti.queryItems = [URLQueryItem(name: "sessione", value: sessione), URLQueryItem(name: "benvenuto", value: "1")]
        guard let url = parti.url else { fase = .chiusa("Indirizzo del servizio non valido."); return }
        guard !chiave.isEmpty else { fase = .chiusa("Manca la chiave dell’app."); return }
        fase = .apertura; sottotitoli = Sottotitoli(); secondi = 0; delega = false; self.sessione = sessione
        guard await AVAudioApplication.requestRecordPermission() else { fase = .chiusa("Serve il permesso del microfono: sull’iPhone, app Watch › Privacy › Microfono."); return }
        let mio = UUID(); giro = mio
        // 1. L'audio, prima di tutto.
        rilascio?.cancel(); rilascio = nil
        let audio = AVAudioSession.sharedInstance()
        do {
            try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
            try await attiva(audio)
        } catch { guard giro == mio else { return }; ferma(motivo: "Audio dell’orologio non disponibile: \(error.localizedDescription)"); return }
        guard giro == mio else { return }
        // 2. Il collegamento con il servizio.
        var richiesta = URLRequest(url: url)
        richiesta.setValue("Bearer " + chiave, forHTTPHeaderField: "Authorization")
        parti.queryItems = [URLQueryItem(name: "sessione", value: sessione), URLQueryItem(name: "benvenuto", value: "0")]
        riprove = 0; richiestaDiRiserva = parti.url.map { var r = URLRequest(url: $0); r.setValue("Bearer " + chiave, forHTTPHeaderField: "Authorization"); return r }
        let s = URLSession.shared.webSocketTask(with: richiesta)
        socket = s
        s.resume()
        ricevi(s, giro: mio)
    }

    // Su watchOS l'attivazione dell'audio è asincrona e può fallire (orologio bloccato, altra app in chiamata).
    private func attiva(_ audio: AVAudioSession) async throws {
        try await withCheckedThrowingContinuation { (fine: CheckedContinuation<Void, Error>) in
            audio.activate(options: []) { ok, errore in
                if ok { fine.resume() } else { fine.resume(throwing: errore ?? URLError(.cannotConnectToHost)) }
            }
        }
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
                    if http == nil || http == 101, motivo.isEmpty, self.engine != nil, self.riprove < 3, let riserva = self.richiestaDiRiserva {
                        self.riprove += 1
                        self.interrompi(); self.fase = .apertura; self.microfono = Data()
                        let nuovo = URLSession.shared.webSocketTask(with: riserva)
                        self.socket = nuovo; nuovo.resume(); self.ricevi(nuovo, giro: mio)
                        return
                    }
                    self.ferma(motivo: http == 503 ? "voce_non_configurata" : http == 401 ? "Chiave non accettata" : motivo.isEmpty ? "collegamento perso" : motivo)
                }
            }
        }
    }

    private func gestisci(_ i: IngressoVoce) {
        switch i {
        case .pronta:
            do { try avviaAudio(); fase = .ascolto; avviaOrologio() }
            catch { ferma(motivo: "Audio dell’orologio non disponibile: \(error.localizedDescription)") }
        case .audio(let pcm): suona(pcm)
        case .interrompi: interrompi()
        case .testoUtente, .testoVoce: sottotitoli.applica(i); if case .testoUtente = i { delega = false }
        case .delega: delega = true
        case .errore: break
        case .chiusa(let motivo): ferma(motivo: motivo)
        }
    }

    private func avviaAudio() throws {
        guard engine == nil else { return }
        let engine = AVAudioEngine(), player = AVAudioPlayerNode()
        do {
            // Elaborazione della voce (toglie l'eco): se l'orologio non la concede, si va avanti senza.
            try? engine.inputNode.setVoiceProcessingEnabled(true)
            senzaEco = engine.inputNode.isVoiceProcessingEnabled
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
            osservatore = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.giro == mio, let engine = self.engine, let player = self.player else { return }
                    engine.stop(); engine.connect(player, to: engine.mainMixerNode, format: self.formatoUscita); engine.connect(engine.mainMixerNode, to: engine.outputNode, format: nil)
                    self.riproduzione = UUID(); self.inCoda = 0
                    do { try engine.start(); player.play() } catch { self.ferma(motivo: "Audio dell’orologio interrotto.") }
                }
            }
        } catch {
            engine.inputNode.removeTap(onBus: 0); engine.stop(); try? engine.inputNode.setVoiceProcessingEnabled(false)
            self.engine = nil; self.player = nil; formatoUscita = nil
            throw error
        }
    }

    // Se l'orologio non toglie l'eco, il microfono risente la voce dall'altoparlante e la voce si interrompe da sola dopo
    // mezza frase (segnalato dall'utente). Allora, mentre la voce parla (e per mezzo secondo dopo), al servizio va silenzio:
    // si parla a turno. Per fermarla c'è «Chiudi».
    private var senzaEco = false
    private var fineVoce = Date.distantPast
    private func mandaMicrofono(_ dati: Data) {
        if inCoda > 0 { fineVoce = Date() }
        let muto = !senzaEco && (inCoda > 0 || Date().timeIntervalSince(fineVoce) < 0.5)
        microfono.append(muto ? Data(count: dati.count) : dati)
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

    // Rilascia l'audio «da chiamata»: categoria ambiente subito, poi spegnimento riprovato se il sistema lo rifiuta.
    func rilasciaAudio() {
        guard engine == nil, !attiva else { return }
        rilascio?.cancel()
        let audio = AVAudioSession.sharedInstance()
        try? audio.setCategory(.ambient, mode: .default, options: [])
        if (try? audio.setActive(false, options: .notifyOthersOnDeactivation)) != nil { rilascio = nil; return }
        rilascio = Task { @MainActor [weak self] in
            for _ in 0..<20 {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, !Task.isCancelled, self.engine == nil, !self.attiva else { return }
                try? audio.setCategory(.ambient, mode: .default, options: [])
                if (try? audio.setActive(false, options: .notifyOthersOnDeactivation)) != nil { self.rilascio = nil; return }
            }
        }
    }

    private func ferma(motivo: String) {
        giro = UUID(); riproduzione = UUID(); orologio?.cancel(); orologio = nil
        if let osservatore { NotificationCenter.default.removeObserver(osservatore) }; osservatore = nil
        socket?.cancel(with: .normalClosure, reason: nil); socket = nil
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
