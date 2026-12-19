import ImageIO
import UIKit
import UniformTypeIdentifiers

/// The content each case shares, made on the device at run time so the repository holds no binary
/// fixtures. Every file name and text carries the run's token (`noli-uitest-<token>`), so the UI
/// tests can tell this run's content from anything else in Noli. Files go in the host app's own
/// temporary folder.
struct Fixtures {
  let token: String

  /// The prefix of every name and text this run shares.
  var tag: String { "noli-uitest-\(token)" }

  private var directory: URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("noli-share-uitest", isDirectory: true)
  }


  /// What to hand the share sheet: activity items, or item providers where the case needs exact
  /// type identifiers.
  enum Items {
    case activityItems([Any])
    case itemProviders([NSItemProvider])
  }

  func items(for shareCase: ShareCase) throws -> Items {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    removeEarlierFixtures()
    switch shareCase {
    case .link:
      return .activityItems([URL(string: "https://example.com/\(tag)")!])
    case .text:
      return .activityItems(["Plain text from \(tag)"])
    case .richText:
      return .itemProviders([richTextProvider()])
    case .screenshot:
      return .activityItems([try png("\(tag)-screenshot.png", top: .systemTeal, bottom: .systemOrange)])
    case .heic:
      return .activityItems([try heic("\(tag)-photo.heic")])
    case .pdf:
      return .activityItems([try pdf("\(tag)-document.pdf")])
    case .folder:
      return .activityItems([try folder("\(tag)-folder")])
    case .twoImages:
      return .activityItems([
        try png("\(tag)-first.png", top: .systemIndigo, bottom: .systemYellow),
        try png("\(tag)-second.png", top: .systemPink, bottom: .systemGreen),
      ])
    }
  }

  /// Earlier tests' files: the extension copied them while those shares ran.
  private func removeEarlierFixtures() {
    let entries = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    for entry in entries where !entry.contains(tag) {
      try? FileManager.default.removeItem(at: directory.appendingPathComponent(entry))
    }
  }

  /// A selection as Notes offers it: RTF and plain text for the same words.
  private func richTextProvider() -> NSItemProvider {
    let text = "Rich text from \(tag)"
    let attributed = NSAttributedString(
      string: text,
      attributes: [.font: UIFont.boldSystemFont(ofSize: 17), .foregroundColor: UIColor.systemRed]
    )
    let rtf = try? attributed.data(
      from: NSRange(location: 0, length: attributed.length),
      documentAttributes: [.documentType: NSAttributedString.DocumentType.rtf]
    )
    let provider = NSItemProvider()
    provider.registerDataRepresentation(forTypeIdentifier: UTType.rtf.identifier, visibility: .all) { completion in
      completion(rtf, nil)
      return nil
    }
    provider.registerObject(text as NSString, visibility: .all)
    return provider
  }

  private func write(_ data: Data, _ name: String) throws -> URL {
    let url = directory.appendingPathComponent(name)
    try data.write(to: url, options: .atomic)
    return url
  }

  /// A 400×300 image (at scale 1): one colour over another, with the run's token written on it.
  private func image(top: UIColor, bottom: UIColor) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: CGSize(width: 400, height: 300), format: format).image { context in
      top.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 400, height: 150))
      bottom.setFill()
      context.fill(CGRect(x: 0, y: 150, width: 400, height: 150))
      (token as NSString).draw(
        at: CGPoint(x: 12, y: 12),
        withAttributes: [.font: UIFont.monospacedSystemFont(ofSize: 14, weight: .regular)]
      )
    }
  }

  private func png(_ name: String, top: UIColor, bottom: UIColor) throws -> URL {
    guard let data = image(top: top, bottom: bottom).pngData() else { throw FixtureError.encode(name) }
    return try write(data, name)
  }

  /// Stored 400×300 with EXIF orientation 6, so it shows upright as 300×400, and a GPS position.
  private func heic(_ name: String) throws -> URL {
    guard let cgImage = image(top: .systemRed, bottom: .systemBlue).cgImage else {
      throw FixtureError.encode(name)
    }
    let url = directory.appendingPathComponent(name)
    try? FileManager.default.removeItem(at: url)
    guard
      let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.heic.identifier as CFString, 1, nil)
    else { throw FixtureError.encode(name) }
    let properties: [CFString: Any] = [
      kCGImagePropertyOrientation: 6,
      // A neutral position (the Greenwich meridian), there only to be stripped.
      kCGImagePropertyGPSDictionary: [
        kCGImagePropertyGPSLatitude: 51.4779,
        kCGImagePropertyGPSLatitudeRef: "N",
        kCGImagePropertyGPSLongitude: 0.0,
        kCGImagePropertyGPSLongitudeRef: "E",
      ],
    ]
    CGImageDestinationAddImage(destination, cgImage, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw FixtureError.encode(name) }
    return url
  }

  private func pdf(_ name: String) throws -> URL {
    let data = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 612, height: 792)).pdfData { context in
      context.beginPage()
      ("PDF from \(tag)" as NSString).draw(
        at: CGPoint(x: 72, y: 72),
        withAttributes: [.font: UIFont.systemFont(ofSize: 18)]
      )
    }
    return try write(data, name)
  }

  private func folder(_ name: String) throws -> URL {
    let url = directory.appendingPathComponent(name, isDirectory: true)
    try? FileManager.default.removeItem(at: url)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    try Data("one".utf8).write(to: url.appendingPathComponent("one.txt"))
    try Data("two".utf8).write(to: url.appendingPathComponent("two.txt"))
    return url
  }
}

enum FixtureError: LocalizedError {
  case encode(String)

  var errorDescription: String? {
    switch self {
    case .encode(let name): "Could not make \(name)"
    }
  }
}
