import XCTest

// Prova dell'interfaccia nel simulatore, con un Worker in locale e il Claude finto (ios/prova-simulatore.mjs):
// elenco delle sessioni, cronologia, un messaggio, «Consenti» su un permesso, «Continua sul Mac», il tasto della voce. Le schermate vanno
// nella cartella indicata da CLAUDEVOCE_SCHERMATE.
final class ClaudeVoceUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        if let indirizzo = ProcessInfo.processInfo.environment["CLAUDEVOCE_INDIRIZZO"] { app.launchArguments += ["-indirizzo", indirizzo] }
        app.launch()
    }

    private func schermata(_ nome: String) {
        guard let cartella = ProcessInfo.processInfo.environment["CLAUDEVOCE_SCHERMATE"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: cartella).appendingPathComponent(nome + ".png"))
    }
    private func testi(_ parte: String) -> XCUIElementQuery { app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", parte)) }
    private func aspettaUnoInPiu(_ query: XCUIElementQuery, prima: Int, _ messaggio: String, timeout: TimeInterval = 20) {
        let attesa = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in query.count > prima }, object: nil)
        XCTAssertEqual(XCTWaiter().wait(for: [attesa], timeout: timeout), .completed, messaggio)
    }
    private func scrivi(_ testo: String) {
        let campo = app.textFields["Scrivi a Claude"]
        XCTAssertTrue(campo.waitForExistence(timeout: 5), "manca il campo di testo")
        campo.tap(); campo.typeText(testo)
        app.buttons["Invia"].tap()
    }

    func testSessioniCronologiaPermessiEVoce() {
        // Elenco: le sessioni del Mac (come nell'app Claude)
        XCTAssertTrue(testi("Mac collegato").firstMatch.waitForExistence(timeout: 30), "il Mac deve risultare collegato")
        let prova = testi("Prova del progetto ClaudeVoce").firstMatch
        XCTAssertTrue(prova.waitForExistence(timeout: 15), "nell’elenco deve esserci la sessione fissata")
        XCTAssertTrue(testi("Sessione nella cartella Documenti").firstMatch.exists, "e anche l’altra")
        XCTAssertTrue(app.otherElements["Claude sta lavorando"].waitForExistence(timeout: 5) || app.images["Claude sta lavorando"].exists || app.descendants(matching: .any)["Claude sta lavorando"].exists, "la sessione al lavoro sul Mac ha il cerchietto")
        schermata("1-elenco")

        // Il filtro, come nell'app Claude: di base le sessioni col Controllo remoto
        app.buttons["Filtro"].tap()
        XCTAssertTrue(app.buttons["Solo le fissate"].waitForExistence(timeout: 5), "il filtro offre le fissate")
        schermata("1b-filtro")
        app.buttons["Come l’app Claude"].tap()
        XCTAssertTrue(prova.waitForExistence(timeout: 5), "dopo il filtro la sessione c’è ancora")

        // Una sessione: la cronologia arriva dal Mac
        prova.tap()
        XCTAssertTrue(testi("Ci sono 20 test e passano tutti.").firstMatch.waitForExistence(timeout: 15), "deve comparire la cronologia")
        XCTAssertTrue(testi("Quanti test ci sono nel progetto?").firstMatch.exists, "con le domande di prima")
        schermata("2-cronologia")

        // Un messaggio: la risposta arriva nella stessa sessione
        let unico = "Ciao dal simulatore \(Int(Date().timeIntervalSince1970))"
        scrivi(unico)
        XCTAssertTrue(testi("Ho ricevuto: «\(unico)»").firstMatch.waitForExistence(timeout: 20), "deve arrivare la risposta di Claude")
        schermata("3-risposta")

        // Mentre Claude lavora (il Claude finto ci mette 8 secondi): il cerchietto che gira, in alto e nell'elenco
        scrivi("Fai un lavoro lento")
        XCTAssertTrue(app.otherElements["Claude sta lavorando"].waitForExistence(timeout: 5) || testi("Claude sta lavorando").firstMatch.waitForExistence(timeout: 2), "deve vedersi che Claude sta lavorando")
        schermata("3b-al-lavoro")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(testi("Sessioni").firstMatch.waitForExistence(timeout: 5), "si torna all’elenco")
        schermata("3c-elenco-al-lavoro")
        testi("Prova del progetto ClaudeVoce").firstMatch.tap()
        XCTAssertTrue(testi("Ho ricevuto: «Fai un lavoro lento»").firstMatch.waitForExistence(timeout: 20), "poi la risposta arriva")

        // Un permesso: tocco «Consenti» sulla scheda nuova
        let consenti = app.buttons.matching(identifier: "Consenti"), ricevuti = testi("Permesso ricevuto")
        let primaConsenti = consenti.count, primaRicevuti = ricevuti.count
        scrivi("Chiedimi un permesso")
        aspettaUnoInPiu(consenti, prima: primaConsenti, "deve comparire una scheda di permesso con Consenti")
        let nuovo = consenti.element(boundBy: consenti.count - 1)
        for _ in 0..<4 where !nuovo.isHittable { app.scrollViews.firstMatch.swipeUp() }
        schermata("4-permesso")
        nuovo.tap()
        aspettaUnoInPiu(ricevuti, prima: primaRicevuti, "Claude deve rispondere «Permesso ricevuto» dopo Consenti")
        XCTAssertTrue(testi("Permesso dato").firstMatch.waitForExistence(timeout: 5), "la scheda deve dire «Permesso dato»")
        schermata("5-permesso-dato")

        // «Continua sul Mac»: l'app Claude nelle prove non si apre davvero, ma l'esito deve comparire in chat
        let passata = testi("Aperta nell’app Claude sul Mac")
        let primaPassata = passata.count
        app.buttons["Continua sul Mac"].tap()
        XCTAssertTrue(app.buttons["Apri sul Mac"].waitForExistence(timeout: 5), "prima di aprire, l’app spiega che cosa fa il tasto")
        schermata("5a-spiegazione")
        app.buttons["Apri sul Mac"].tap()
        aspettaUnoInPiu(passata, prima: primaPassata, "la chat deve dire che la sessione è aperta sul Mac")
        schermata("5b-continua-sul-mac")

        // La voce: nel Worker in locale non c'è la chiave OpenAI, quindi la chiamata deve dirlo (mai fingere che parta)
        app.buttons["Parla"].tap()
        let detto = NSPredicate { _, _ in self.testi("non è ancora attiva").firstMatch.exists || self.testi("Ti ascolto").firstMatch.exists || self.testi("Chiamata chiusa").firstMatch.exists }
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: detto, object: nil)], timeout: 20), .completed, "la chiamata deve dire com’è andata")
        schermata("6-voce")

        // Indietro all'elenco
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(testi("Sessioni").firstMatch.waitForExistence(timeout: 5), "si torna all’elenco")
        schermata("7-elenco-dopo")
    }
}
