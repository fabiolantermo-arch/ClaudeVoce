import SwiftUI

// La scelta della voce, uguale sull'iPhone e sull'Apple Watch: di base Sami di ElevenLabs, oppure gpt-live-1 di OpenAI.
// La scelta sta nel servizio, così vale per tutti e due. Cambiare voce vale dalla chiamata successiva.
@MainActor
final class SceltaVoce: ObservableObject {
    @Published private(set) var catalogo = CatalogoVoci()
    @Published private(set) var messaggio = ""
    @Published private(set) var inCorso: String?           // la voce che si sta impostando

    private func richiesta(_ indirizzo: String, _ chiave: String, corpo: [String: Any]? = nil) async -> (Int, Data)? {
        guard !chiave.isEmpty, let base = CatalogoVoci.base(daChat: indirizzo), let url = URL(string: base.absoluteString + "/api/voce/preferenze") else { return nil }
        var r = URLRequest(url: url); r.timeoutInterval = 20
        r.setValue("Bearer " + chiave, forHTTPHeaderField: "Authorization")
        if let corpo { r.httpMethod = "POST"; r.httpBody = try? JSONSerialization.data(withJSONObject: corpo); r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        guard let (dati, risposta) = try? await URLSession.shared.data(for: r), let http = risposta as? HTTPURLResponse else { return nil }
        return (http.statusCode, dati)
    }

    func carica(indirizzo: String, chiave: String) async {
        guard let (stato, dati) = await richiesta(indirizzo, chiave), stato == 200, let c = CatalogoVoci.leggi(dati) else { if catalogo.voci.isEmpty { messaggio = "Non riesco a leggere le voci dal servizio." }; return }
        catalogo = c; messaggio = ""
    }

    // Vale l'esito del servizio: la voce risulta cambiata solo se lui lo conferma.
    func scegli(_ voce: VoceDisponibile, indirizzo: String, chiave: String) async {
        guard inCorso == nil, voce.id != catalogo.scelta else { return }
        inCorso = voce.id; defer { inCorso = nil }
        guard let (stato, dati) = await richiesta(indirizzo, chiave, corpo: ["fornitore": voce.fornitore, "voce": voce.voce]) else { messaggio = "Servizio non raggiungibile: voce non cambiata."; return }
        let v = (try? JSONSerialization.jsonObject(with: dati) as? [String: Any]) ?? [:]
        if stato == 200, v["ok"] as? Bool == true { catalogo.scelta = voce.id; messaggio = "" }
        else { messaggio = "Voce non cambiata (\(v["motivo"] as? String ?? "errore \(stato)"))." }
    }
}

// L'elenco delle voci, per fornitore, con il segno su quella scelta.
struct ElencoVoci: View {
    @StateObject private var scelta = SceltaVoce()
    let indirizzo: String
    let chiave: String

    var body: some View {
        List {
            if scelta.catalogo.voci.isEmpty { Text(scelta.messaggio.isEmpty ? "Carico le voci…" : scelta.messaggio).font(.footnote).foregroundStyle(.secondary) }
            ForEach(CatalogoVoci.fornitori, id: \.self) { fornitore in
                let voci = scelta.catalogo.voci(di: fornitore)
                if !voci.isEmpty {
                    Section {
                        ForEach(voci) { voce in
                            Button { Task { await scelta.scegli(voce, indirizzo: indirizzo, chiave: chiave) } } label: {
                                HStack {
                                    Text(voce.nome).foregroundStyle(.primary)
                                    Spacer()
                                    if scelta.inCorso == voce.id { ProgressView() }
                                    else if scelta.catalogo.scelta == voce.id { Image(systemName: "checkmark").foregroundStyle(.tint) }
                                }
                            }
                            .accessibilityIdentifier("voce-" + voce.nome)
                        }
                    } header: { Text(CatalogoVoci.nome(fornitore: fornitore)) } footer: {
                        if scelta.catalogo.pronti[fornitore] == false { Text("Non ancora attiva sul servizio.") }
                    }
                }
            }
            if !scelta.messaggio.isEmpty && !scelta.catalogo.voci.isEmpty { Text(scelta.messaggio).font(.footnote).foregroundStyle(.red) }
        }
        .navigationTitle("Voce")
        .task { await scelta.carica(indirizzo: indirizzo, chiave: chiave) }
    }
}
