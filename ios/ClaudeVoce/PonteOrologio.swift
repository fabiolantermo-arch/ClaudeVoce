import Foundation
import WatchConnectivity

// Passa all'app ClaudeVoce dell'Apple Watch la chiave dell'app e l'indirizzo del servizio, così l'orologio può
// collegarsi da solo. Il passaggio avviene tra iPhone e orologio abbinati (WatchConnectivity); sull'orologio la chiave
// finisce nel suo Portachiavi. Si manda quando cambia, oppure quando l'orologio la chiede.
final class PonteOrologio: NSObject, WCSessionDelegate {
    static let unico = PonteOrologio()
    // Li fornisce l'app: la chiave dal Portachiavi e l'indirizzo in uso.
    var dati: () -> (chiave: String, indirizzo: String) = { ("", "") }

    func avvia() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    private func pacchetto() -> [String: Any]? {
        let d = dati()
        // Solo una chiave vera verso il servizio vero: mai l'indirizzo delle prove in locale.
        guard d.chiave.count >= 32, d.indirizzo.hasPrefix("wss://") else { return nil }
        return ["chiave": d.chiave, "indirizzo": d.indirizzo]
    }

    // Manda la chiave all'orologio, una volta per ogni chiave o indirizzo diverso.
    func manda() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated, WCSession.default.isWatchAppInstalled, let p = pacchetto() else { return }
        // Al massimo un invio per avvio dell'app e per coppia chiave-indirizzo; l'orologio ignora una chiave uguale.
        let impronta = "\(p["chiave"] ?? "")|\(p["indirizzo"] ?? "")"
        guard impronta != mandata else { return }
        mandata = impronta
        WCSession.default.transferUserInfo(p)
    }
    private var mandata = ""

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) { manda() }
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { WCSession.default.activate() }
    func sessionWatchStateDidChange(_ session: WCSession) { manda() }
    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        replyHandler(message["chiedo"] as? String == "chiave" ? (pacchetto() ?? [:]) : [:])
    }
}
