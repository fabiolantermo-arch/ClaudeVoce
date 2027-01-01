// Disegna l'icona dell'app (1024×1024, senza trasparenza): sfondo arancio caldo sfumato, fumetto bianco con onde
// sonore. Uso: swift ios/icona.swift ios/ClaudeVoce/Assets.xcassets/AppIcon.appiconset/AppIcon.png
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let lato = 1024
let destinazione = CommandLine.arguments.dropFirst().first ?? "AppIcon.png"
guard let c = CGContext(data: nil, width: lato, height: lato, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { fatalError("contesto") }

let colori = [CGColor(red: 0.85, green: 0.47, blue: 0.34, alpha: 1), CGColor(red: 0.62, green: 0.27, blue: 0.20, alpha: 1)] as CFArray
let sfumatura = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!, colors: colori, locations: [0, 1])!
c.drawLinearGradient(sfumatura, start: CGPoint(x: 0, y: CGFloat(lato)), end: CGPoint(x: CGFloat(lato), y: 0), options: [])

// Fumetto
let fumetto = CGMutablePath()
fumetto.addRoundedRect(in: CGRect(x: 172, y: 300, width: 680, height: 470), cornerWidth: 150, cornerHeight: 150)
fumetto.move(to: CGPoint(x: 300, y: 320))
fumetto.addLine(to: CGPoint(x: 250, y: 190))
fumetto.addLine(to: CGPoint(x: 420, y: 310))
fumetto.closeSubpath()
c.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
c.addPath(fumetto); c.fillPath()

// Onde sonore (barre arrotondate)
c.setFillColor(CGColor(red: 0.70, green: 0.33, blue: 0.24, alpha: 1))
let altezze: [CGFloat] = [110, 230, 330, 230, 110]
for (i, h) in altezze.enumerated() {
    let x = 302 + CGFloat(i) * 90, centro: CGFloat = 535
    c.addPath(CGPath(roundedRect: CGRect(x: x, y: centro - h / 2, width: 56, height: h), cornerWidth: 28, cornerHeight: 28, transform: nil))
}
c.fillPath()

guard let immagine = c.makeImage(),
      let file = CGImageDestinationCreateWithURL(URL(fileURLWithPath: destinazione) as CFURL, UTType.png.identifier as CFString, 1, nil) else { fatalError("png") }
CGImageDestinationAddImage(file, immagine, nil)
guard CGImageDestinationFinalize(file) else { fatalError("scrittura") }
print("icona scritta: \(destinazione)")
