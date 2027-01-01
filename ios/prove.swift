// Prove del cuore dell'app (Conversazione.swift) sul Mac, senza iPhone e senza rete. Si lanciano con ios/prove.mjs.
import Foundation

var fallite = 0
func verifica(_ condizione: @autoclosure () -> Bool, _ frase: String) {
    if condizione() { print("PASS " + frase) } else { print("FAIL " + frase); fallite += 1 }
}

let A = "0a0a0a0a-1111-4222-8333-444444444444", B = "0b0b0b0b-1111-4222-8333-444444444444", C = "0c0c0c0c-1111-4222-8333-444444444444"

@main
struct Prove {
    static func main() {
        // Lettura del protocollo
        verifica(Protocollo.leggi("pong") == nil, "il pong del ping è ignorato")
        verifica(Protocollo.leggi("{rotto") == nil, "il testo non JSON è ignorato")
        verifica(Protocollo.leggi(#"{"tipo":"comando","x":1}"#) == nil, "i tipi sconosciuti sono ignorati")
        verifica(Protocollo.leggi(#"{"tipo":"collegato","ruolo":"app","mac":{"collegato":true,"cartella":"MacBook"}}"#) == .collegato(mac: StatoMac(collegato: true, cartella: "MacBook")), "collegato con il nome del Mac")
        verifica(Protocollo.leggi(#"{"tipo":"evento","seq":3,"voce":{"tipo":"rm"}}"#) == nil, "un evento di tipo sconosciuto è ignorato")
        verifica(Protocollo.leggi(#"{"tipo":"consegnato","id":"m1","sessione":"\#(A)"}"#) == .consegnato(id: "m1", sessione: A), "consegnato con la sessione")
        verifica(Protocollo.leggi(#"{"tipo":"spostata","da":"\#(A)","a":"\#(B)"}"#) == .spostata(da: A, a: B), "sessione spostata su una copia")
        verifica(Protocollo.leggi(#"{"tipo":"spostata","da":"x","a":"\#(B)"}"#) == nil, "spostata con un id non valido è ignorata")
        let elenco = Protocollo.leggi(#"{"tipo":"elenco","sessioni":[{"id":"\#(A)","titolo":"Robottino3","cartella":"/Users/x/robottino","ultimo":1000,"attiva":true,"telefono":false,"lavora":false,"attesa":true},{"id":"rotto","titolo":"x","cartella":"/x","ultimo":1}]}"#)
        verifica(elenco == .elenco([InfoSessione(id: A, titolo: "Robottino3", cartella: "/Users/x/robottino", ultimo: 1000, attiva: true, attesa: true)]), "l’elenco si legge e scarta le voci non valide")
        // «Continua sul Mac»
        verifica(Protocollo.passa(sessione: A) == #"{"sessione":"\#(A)","tipo":"passa"}"#, "la richiesta di continuare sul Mac")
        verifica(Protocollo.leggi(#"{"tipo":"passata","sessione":"\#(A)","ok":true,"a":"\#(B)"}"#) == .passata(sessione: A, ok: true, motivo: "", a: B), "esito: passata, con il nuovo id")
        verifica(Protocollo.leggi(#"{"tipo":"passata","sessione":"\#(A)","ok":false,"motivo":"al_lavoro","a":"\#(B)"}"#) == .passata(sessione: A, ok: false, motivo: "al_lavoro", a: nil), "esito: non passata, con il motivo")
        verifica(Protocollo.leggi(#"{"tipo":"passata","sessione":"x","ok":true}"#) == nil, "esito con una sessione non valida ignorato")
        var pm = Archivio()
        pm.applica(.elenco([InfoSessione(id: A, titolo: "Robottino3", cartella: "/Users/x/robottino", ultimo: 2, remota: true)]))
        pm.aperta = A
        pm.applica(.cronologia(sessione: A, voci: [VoceCronologia(ruolo: "utente", testo: "Ciao")], inizio: 0, totale: 1))
        pm.applica(.passata(sessione: A, ok: false, motivo: "al_lavoro", a: nil))
        verifica(pm.aperta == A && pm.chat[A]?.elementi.last?.tipo == .avviso && (pm.chat[A]?.elementi.last?.testo.contains("sta ancora lavorando") ?? false), "se non passa, la chat dice perché e resta dov’è")
        pm.applica(.passata(sessione: A, ok: true, motivo: "", a: B))
        verifica(pm.aperta == B && pm.chat[A] == nil && pm.chat[B]?.elementi.first?.testo == "Ciao", "se passa, la chat segue il nuovo id con la sua cronologia")
        verifica(pm.chat[B]?.elementi.last?.testo.contains("app Claude sul Mac") ?? false, "e dice che ora è nell’app Claude sul Mac")
        verifica(pm.sessioni.first?.id == B && pm.sessioni.first?.titolo == "Robottino3", "nell’elenco prende il nome della sessione di partenza")
        pm.applica(.nonDisponibile(richiesta: "passa", motivo: "mac_scollegato"))
        verifica(pm.chat[B]?.elementi.last?.testo.contains("il mac non è collegato") ?? false, "senza Mac lo dice nella chat aperta")
        let alMac = Protocollo.leggi(#"{"tipo":"elenco","sessioni":[{"id":"\#(A)","titolo":"L","cartella":"/x","ultimo":1,"alMac":true}]}"#)
        verifica(alMac == .elenco([InfoSessione(id: A, titolo: "L", cartella: "/x", ultimo: 1, alMac: true)]), "l’elenco dice se Claude sta lavorando alla sessione sul Mac")
        let conPasso = Protocollo.leggi(#"{"tipo":"elenco","sessioni":[{"id":"\#(A)","titolo":"L","cartella":"/x","ultimo":1,"alMac":true,"passo":"Bash: Lancia i test"}]}"#)
        verifica(conPasso == .elenco([InfoSessione(id: A, titolo: "L", cartella: "/x", ultimo: 1, alMac: true, passo: "Bash: Lancia i test")]), "l’elenco dice anche che cosa sta facendo Claude sul Mac")
        let segni = Protocollo.leggi(#"{"tipo":"elenco","sessioni":[{"id":"\#(A)","titolo":"L","cartella":"/x","ultimo":1,"fissata":true,"remota":false,"laterale":true}]}"#)
        verifica(segni == .elenco([InfoSessione(id: A, titolo: "L", cartella: "/x", ultimo: 1, fissata: true, laterale: true)]), "l’elenco porta fissata, remota e laterale")
        // Il filtro dell'elenco
        let C = "0c0c0c0c-1111-4222-8333-444444444444", D = "0d0d0d0d-1111-4222-8333-444444444444"
        let varie = [InfoSessione(id: A, titolo: "Remota", cartella: "/x", ultimo: 4, remota: true),
                     InfoSessione(id: B, titolo: "Fissata", cartella: "/x", ultimo: 3, fissata: true),
                     InfoSessione(id: C, titolo: "Laterale", cartella: "/x", ultimo: 2, laterale: true),
                     InfoSessione(id: D, titolo: "Dal telefono", cartella: "/x", ultimo: 1, telefono: true)]
        verifica(Filtro.remote.applica(varie).map(\.id) == [A, D], "come l’app Claude: Controllo remoto, più quelle del telefono")
        verifica(Filtro.fissate.applica(varie).map(\.id) == [B, D], "solo le fissate, più quelle del telefono")
        verifica(Filtro.tutte.applica(varie).count == 4, "tutte")
        let senzaSegni = [InfoSessione(id: A, titolo: "x", cartella: "/x", ultimo: 1)]
        verifica(Filtro.remote.applica(senzaSegni).count == 1, "senza l’app Claude sul Mac si vedono tutte")
        let vecchia = try? JSONDecoder().decode(InfoSessione.self, from: Data(#"{"id":"\#(A)","titolo":"t","cartella":"/x","ultimo":1,"attiva":true,"telefono":false,"lavora":false,"attesa":false}"#.utf8))
        verifica(vecchia?.attiva == true && vecchia?.remota == false, "un archivio salvato dalla versione di prima si legge ancora")
        verifica(Protocollo.leggi(#"{"tipo":"cronologia","sessione":"\#(A)","voci":[{"ruolo":"utente","testo":"Ciao"},{"ruolo":"sistema","testo":"x"}],"inizio":0,"totale":2}"#)
                 == .cronologia(sessione: A, voci: [VoceCronologia(ruolo: "utente", testo: "Ciao")], inizio: 0, totale: 2), "la cronologia si legge e scarta i ruoli sconosciuti")

        // Messaggi mandati: JSON come lo vuole il Worker
        verifica(Protocollo.messaggio(id: "m1", testo: "Ciao", sessione: A) == #"{"id":"m1","sessione":"\#(A)","testo":"Ciao","tipo":"messaggio"}"#, "messaggio in una sessione")
        verifica(Protocollo.messaggio(id: "m1", testo: "Ciao", cartella: "/Users/x/p") == #"{"cartella":"\/Users\/x\/p","id":"m1","testo":"Ciao","tipo":"messaggio"}"#, "messaggio per una sessione nuova, con la cartella")
        verifica(Protocollo.permesso(id: "abcde", si: false) == #"{"id":"abcde","scelta":"no","tipo":"permesso"}"#, "permesso in uscita")
        verifica(Protocollo.cronologia(sessione: A, prima: 50) == #"{"prima":50,"sessione":"\#(A)","tipo":"cronologia"}"#, "richiesta di cronologia più vecchia")
        verifica(Protocollo.guardo(sessione: nil) == #"{"sessione":null,"tipo":"guardo"}"#, "nessuna sessione aperta")
        verifica(Protocollo.interrompi(sessione: A) == #"{"sessione":"\#(A)","tipo":"interrompi"}"#, "interrompi in uscita")

        // Tempi come nell'elenco dell'app Claude
        let ora = Date(timeIntervalSince1970: 1_800_000_000)
        verifica(Protocollo.tempo(ora.addingTimeInterval(-180), adesso: ora) == "3 min", "3 min")
        verifica(Protocollo.tempo(ora.addingTimeInterval(-4 * 3600), adesso: ora) == "4 h", "4 h")
        verifica(Protocollo.tempo(ora.addingTimeInterval(-26 * 3600), adesso: ora) == "1g", "1g")
        verifica(Protocollo.tempo(ora.addingTimeInterval(-20), adesso: ora) == "ora", "ora")

        // Elenco
        var a = Archivio()
        a.applica(.collegato(mac: StatoMac(collegato: true, cartella: "MacBook")))
        a.applica(.elenco([InfoSessione(id: B, titolo: "Vecchia", cartella: "/Users/x/robottino", ultimo: 1), InfoSessione(id: A, titolo: "Nuova", cartella: "/Users/x/Looi", ultimo: 2)]))
        verifica(a.sessioni.map(\.id) == [A, B] && a.elencoCaricato, "l’elenco è dalla più recente")
        verifica(a.cartelle == ["/Users/x/Looi", "/Users/x/robottino"], "le cartelle dei progetti per una sessione nuova")

        // Cronologia: ultima pagina, poi quelle prima
        a.aperta = A
        a.applica(.cronologia(sessione: A, voci: [VoceCronologia(ruolo: "utente", testo: "Domanda"), VoceCronologia(ruolo: "strumento", testo: "Bash: npm test"), VoceCronologia(ruolo: "claude", testo: "Fatto")], inizio: 10, totale: 13))
        verifica(a.chat[A]?.elementi.map(\.tipo) == [.domanda, .strumento, .risposta] && a.chat[A]?.altrePrima == true, "la cronologia compare, con i messaggi precedenti da caricare")
        a.applica(.cronologia(sessione: A, voci: (0..<10).map { VoceCronologia(ruolo: "claude", testo: "v\($0)") }, inizio: 0, totale: 13))
        verifica(a.chat[A]?.elementi.count == 13 && a.chat[A]?.elementi.first?.testo == "v0" && a.chat[A]?.altrePrima == false, "i messaggi precedenti vanno in cima")

        // Un messaggio nella sessione: consegnato solo con la conferma; poi la cronologia nuova lo assorbe senza doppioni
        a.domanda(id: "m1", testo: "Ciao", in: A)
        verifica(a.chat[A]?.dopo.last?.stato == .inViaggio, "appena mandato è «in viaggio»")
        a.applica(.consegnato(id: "m1", sessione: A))
        verifica(a.chat[A]?.dopo.last?.stato == .consegnato && a.chat[A]?.lavora == true, "con la conferma è «consegnato» e Claude lavora")
        var b = a
        b.applica(.elenco([InfoSessione(id: A, titolo: "Nuova", cartella: "/Users/x/Looi", ultimo: 3, lavora: false)]))
        verifica(b.chat[A]?.lavora == false, "l’elenco del Mac corregge lo stato «sta lavorando»")
        b.collegamentoCaduto()
        verifica(b.sessioni.allSatisfy { !$0.lavora }, "senza collegamento nessuna rotellina resta accesa")
        a.applica(.evento(seq: 1, voce: VoceRemota(tipo: "aggiornamento", sessione: A, testo: "Read: a.swift")))
        a.applica(.evento(seq: 2, voce: VoceRemota(tipo: "aggiornamento", sessione: A, testo: "Read: b.swift")))
        verifica(a.chat[A]?.dopo.last?.testo == "Read: a.swift\nRead: b.swift", "gli strumenti di fila stanno in una riga")
        a.applica(.evento(seq: 3, voce: VoceRemota(tipo: "risposta", sessione: A, testo: "Ciao!")))
        a.applica(.evento(seq: 3, voce: VoceRemota(tipo: "risposta", sessione: A, testo: "Ciao!")))
        verifica(a.chat[A]?.dopo.filter { $0.tipo == .risposta }.count == 1, "un evento già visto non si ripete")
        a.applica(.evento(seq: 4, voce: VoceRemota(tipo: "fine", sessione: A)))
        verifica(a.chat[A]?.lavora == false && a.info(A)?.lavora == false, "con «fine» Claude ha finito, anche nell’elenco")
        a.applica(.cronologia(sessione: A, voci: [VoceCronologia(ruolo: "utente", testo: "Ciao"), VoceCronologia(ruolo: "claude", testo: "Ciao!")], inizio: 13, totale: 15))
        verifica(a.chat[A]?.elementi.count == 15 && a.chat[A]?.dopo.isEmpty == true, "la cronologia nuova prende il posto di quanto arrivato dopo, senza doppioni")

        // Eventi di un'altra sessione restano nella loro chat
        a.applica(.evento(seq: 5, voce: VoceRemota(tipo: "risposta", sessione: B, testo: "Altrove")))
        verifica(a.chat[B]?.dopo.last?.testo == "Altrove" && a.chat[A]?.elementi.last?.testo == "Ciao!", "ogni sessione ha la sua chat")

        // Permessi
        a.applica(.evento(seq: 6, voce: VoceRemota(tipo: "permesso", sessione: A, permesso: "nkkoy", strumento: "Bash", descrizione: "Lancia i test", anteprima: "{}")))
        verifica(a.chat[A]?.dopo.last?.stato == .aperto && a.info(A)?.attesa == true, "la richiesta di permesso è aperta: nell’elenco «in attesa»")
        a.sceltaInviata(permesso: "nkkoy", si: true)
        verifica(a.chat[A]?.dopo.last?.stato == .sceltaInviata(true), "dopo il tocco: scelta inviata, in attesa del Mac")
        a.applica(.evento(seq: 7, voce: VoceRemota(tipo: "permesso-chiuso", sessione: A, permesso: "nkkoy", scelta: "si")))
        verifica(a.chat[A]?.dopo.last?.stato == .chiuso(true) && a.info(A)?.attesa == false, "il Mac conferma: permesso dato")
        a.applica(.evento(seq: 8, voce: VoceRemota(tipo: "permesso", sessione: A, permesso: "wyghu", strumento: "Bash")))
        a.applica(.esitoPermesso(id: "wyghu", ok: false, motivo: "nessuna richiesta aperta con questo id"))
        verifica(a.chat[A]?.dopo.last?.stato == .rifiutato("Richiesta già chiusa sul Mac"), "permesso già chiuso sul Mac: lo dice")

        // Copia: continuare una sessione nata altrove sposta la chat sulla copia, anche quella aperta sullo schermo
        a.aperta = B
        a.domanda(id: "m2", testo: "Continua", in: B)
        a.applica(.spostata(da: B, a: C))
        a.applica(.consegnato(id: "m2", sessione: C))
        verifica(a.aperta == C && a.chat[B] == nil && a.chat[C]?.dopo.contains { $0.id == "m2" && $0.stato == .consegnato } == true, "la chat passa alla copia")
        verifica(a.info(C)?.telefono == true && a.info(C)?.titolo == "Vecchia", "la copia compare nell’elenco con lo stesso titolo")

        // Sessione nuova: prende il suo id alla conferma
        a.nuovaSessione(cartella: "/Users/x/Looi", chiave: "nuova-1")
        a.domanda(id: "m3", testo: "Primo messaggio", in: "nuova-1")
        a.applica(.consegnato(id: "m3", sessione: "0d0d0d0d-1111-4222-8333-444444444444"))
        verifica(a.aperta == "0d0d0d0d-1111-4222-8333-444444444444" && a.chat["nuova-1"] == nil, "la sessione nuova prende l’id del Mac")

        // Mai un successo finto
        a.domanda(id: "m4", testo: "Ci sei?", in: A)
        a.applica(.nonConsegnato(id: "m4", motivo: "troppe_sessioni"))
        verifica(a.chat[A]?.dopo.last?.stato == .nonConsegnato("Troppe sessioni al lavoro sul Mac: riprova tra poco"), "non consegnato: motivo in parole semplici")
        a.domanda(id: "m5", testo: "Terzo", in: A)
        a.applica(.mac(StatoMac(collegato: false, cartella: nil)))
        verifica(a.chat[A]?.dopo.last?.stato == .nonConsegnato("Il Mac non è collegato"), "se il Mac si scollega, i messaggi in viaggio non sono consegnati")
        a.domanda(id: "m6", testo: "Quarto", in: A)
        a.collegamentoCaduto()
        verifica(a.chat[A]?.dopo.last?.stato == .nonConsegnato("Collegamento caduto prima della conferma") && !a.mac.collegato, "se cade il collegamento, niente successo finto")

        // Richieste dette a voce: compaiono nella chat già consegnate
        a.applica(.evento(seq: 9, voce: VoceRemota(tipo: "domanda", sessione: A, testo: "Lancia i test", origine: "voce")))
        verifica(a.chat[A]?.dopo.last?.aVoce == true && a.chat[A]?.dopo.last?.stato == .consegnato, "una richiesta detta a voce compare nella chat come consegnata")
        a.applica(.ripreso(ultimo: 20))
        verifica(a.ultimoSeq == 20, "ripreso aggiorna il punto da cui ripartire")
        a.applica(.ripreso(ultimo: 3))
        a.applica(.evento(seq: 4, voce: VoceRemota(tipo: "risposta", sessione: A, testo: "Dopo l’azzeramento")))
        verifica(a.chat[A]?.dopo.last?.testo == "Dopo l’azzeramento", "se il servizio è stato azzerato, gli eventi nuovi non sono scartati")

        // L'archivio si salva e si rilegge uguale
        let dati = try! JSONEncoder().encode(a)
        verifica((try? JSONDecoder().decode(Archivio.self, from: dati)) == a, "l’archivio si salva e si rilegge uguale")
        var lunga = Archivio()
        for i in 1...(Chat.massimo + 20) { lunga.applica(.evento(seq: i, voce: VoceRemota(tipo: "risposta", sessione: A, testo: "r\(i)"))) }
        verifica(lunga.chat[A]?.dopo.count == Chat.massimo && lunga.chat[A]?.dopo.first?.testo == "r21", "ogni chat tiene solo gli ultimi \(Chat.massimo) elementi arrivati")

        // Chiamata vocale
        verifica(VoceProtocollo.leggi(#"{"tipo":"voce.pronta"}"#) == .pronta, "voce pronta")
        verifica(VoceProtocollo.leggi(#"{"type":"session.output_audio.delta","delta":"AQID"}"#) == .audio(Data([1, 2, 3])), "l’audio della voce si decodifica")
        verifica(VoceProtocollo.leggi(#"{"type":"session.input_audio.speech_started"}"#) == .interrompi, "quando l’utente parla la voce si interrompe")
        verifica(VoceProtocollo.leggi(#"{"type":"session.delegation.created"}"#) == .delega, "la delega a Claude Code si vede")
        verifica(VoceProtocollo.leggi(#"{"tipo":"voce.chiusa","motivo":"tempo_finito"}"#) == .chiusa("tempo_finito"), "chiusura con il motivo")
        verifica(VoceProtocollo.leggi(#"{"type":"session.commentary.append","content":"x"}"#) == nil, "eventi sconosciuti ignorati")
        verifica(VoceProtocollo.audio(Data([1, 2, 3])) == #"{"type":"session.input_audio.append","audio":"AQID"}"#, "il microfono va come vuole il Worker")
        verifica(VoceProtocollo.indirizzo(daChat: "wss://claudevoce.esempio.dev/api/app")?.absoluteString == "wss://claudevoce.esempio.dev/api/voce", "indirizzo della voce ricavato da quello della chat")
        verifica(VoceProtocollo.indirizzo(daChat: "ws://claudevoce.esempio.dev/api/app") == nil, "solo wss")
        verifica(VoceProtocollo.spiega("voce_non_configurata").contains("non è ancora attiva"), "voce non configurata spiegata")
        verifica(VoceProtocollo.spiega("elevenlabs_chiusa").contains("ElevenLabs"), "chiusura di ElevenLabs spiegata")
        // La voce scelta
        let voci = CatalogoVoci.leggi(Data(#"{"scelta":{"fornitore":"elevenlabs","voce":"v1"},"voci":{"elevenlabs":[{"id":"v1","nome":"Sami"},{"id":"v2","nome":"Eric"}],"openai":[{"id":"marin","nome":"Marin"},{"nome":"senza id"}]},"pronti":{"elevenlabs":false,"openai":true}}"#.utf8))
        verifica(voci?.voci.map(\.nome) == ["Sami", "Eric", "Marin"] && voci?.sceltaAttuale?.nome == "Sami" && voci?.pronti["elevenlabs"] == false, "il catalogo delle voci si legge, con quella scelta e i fornitori pronti")
        verifica(voci?.voci(di: "openai").map(\.id) == ["openai:marin"] && CatalogoVoci.leggi(Data("{}".utf8)) == nil, "voci per fornitore; una risposta senza voci non vale")
        verifica(CatalogoVoci.base(daChat: "wss://claudevoce.esempio.dev/api/app")?.absoluteString == "https://claudevoce.esempio.dev" && CatalogoVoci.base(daChat: "ws://127.0.0.1:8787/api/app")?.absoluteString == "http://127.0.0.1:8787" && CatalogoVoci.base(daChat: "ws://altrove.dev/api/app") == nil, "indirizzo per le richieste semplici: https, http solo verso questo computer")
        var st = Sottotitoli()
        st.applica(.testoUtente("Lancia ")); st.applica(.testoUtente("i test"))
        st.applica(.testoVoce("Ok, ")); st.applica(.testoVoce("lo passo."))
        verifica(st.utente == "Lancia i test" && st.voce == "Ok, lo passo.", "i sottotitoli uniscono i pezzi")
        st.applica(.testoUtente("Grazie"))
        verifica(st.utente == "Grazie" && st.voce == "Ok, lo passo.", "una frase nuova dell’utente sostituisce la vecchia")
        st.applica(.testoVoce(String(repeating: "a", count: 400)))
        verifica(st.voce.count == Sottotitoli.massimo + 1, "i sottotitoli restano corti")

        // Modalità dei permessi e modello
        let conScelte = Protocollo.leggi(#"{"tipo":"elenco","sessioni":[{"id":"\#(A)","titolo":"L","cartella":"/x","ultimo":1,"modo":"auto","modello":"claude-opus-5-5","daPassare":true}]}"#)
        verifica(conScelte == .elenco([InfoSessione(id: A, titolo: "L", cartella: "/x", ultimo: 1, modo: "auto", modello: "claude-opus-5-5", daPassare: true)]), "l’elenco porta modalità, modello e se serve «Continua sul Mac»")
        verifica(Protocollo.imposta(sessione: A, modo: "plan") == #"{"modo":"plan","sessione":"\#(A)","tipo":"imposta"}"#, "il cambio di modalità parte con i soli campi scelti")
        verifica(Protocollo.messaggio(id: "m1", testo: "x", cartella: "/x", modo: "auto", modello: "claude-haiku-5-5") == #"{"cartella":"\/x","id":"m1","modello":"claude-haiku-5-5","modo":"auto","testo":"x","tipo":"messaggio"}"#, "una sessione nuova nasce con modalità e modello scelti")
        verifica(Protocollo.messaggio(id: "m1", testo: "x", sessione: A, modo: "auto") == #"{"id":"m1","sessione":"\#(A)","testo":"x","tipo":"messaggio"}"#, "in una sessione che esiste il messaggio non cambia la modalità")
        var sc = Archivio()
        sc.applica(.elenco([InfoSessione(id: A, titolo: "L", cartella: "/x", ultimo: 1)]))
        sc.applica(.cronologia(sessione: A, voci: [], inizio: 0, totale: 0))
        verifica(Protocollo.leggi(#"{"tipo":"impostata","sessione":"\#(A)","modo":"auto","modello":"claude-opus-5-5","impegno":"high","ok":true}"#) == .impostata(sessione: A, modo: "auto", modello: "claude-opus-5-5", impegno: "high", ok: true, motivo: ""), "esito del cambio letto")
        sc.applica(.impostata(sessione: A, modo: "auto", modello: "claude-opus-5-5", impegno: "high", ok: true, motivo: ""))
        verifica(sc.info(A)?.modo == "auto" && sc.info(A)?.modello == "claude-opus-5-5" && sc.info(A)?.impegno == "high" && sc.chat[A]?.dopo.isEmpty == true, "confermato dal Mac: la sessione mostra la scelta nuova")
        sc.applica(.impostata(sessione: A, modo: "auto", modello: "claude-opus-5-5", impegno: "high", ok: false, motivo: "rifiutato_da_claude"))
        verifica(sc.info(A)?.modo == "auto" && sc.chat[A]?.dopo.last?.tipo == .avviso, "rifiutato: resta com’era e la chat lo dice")
        verifica(Protocollo.imposta(sessione: A, impegno: "low") == #"{"impegno":"low","sessione":"\#(A)","tipo":"imposta"}"# && Scelte.impegni.map(\.id) == ["low", "medium", "high", "xhigh"] && Scelte.impegno("xhigh").nome == "Extra" && Scelte.impegno("").id == "medium" && Scelte.modello("").id == "claude-opus-5-5" && !Scelte.modelli.contains { $0.id.isEmpty }, "impegno basso, medio, alto, extra; niente voci «predefinito»")
        verifica(Scelte.modi.map(\.id) == ["default", "acceptEdits", "plan", "auto", "bypassPermissions"], "le modalità sono quelle dell’app Claude del Mac")

        print(fallite == 0 ? "Tutte le prove dell'app passano." : "\(fallite) prove fallite")
        exit(fallite == 0 ? 0 : 1)
    }
}
