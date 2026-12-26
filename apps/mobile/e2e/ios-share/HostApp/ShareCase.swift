import Foundation

/// One kind of content the harness shares. The UI tests launch the host app with
/// `-shareCase <rawValue> -shareToken <token>` and it opens the share sheet at once.
enum ShareCase: String, CaseIterable {
  /// A web page's link, as Safari shares it.
  case link
  /// Plain text.
  case text
  /// A selection that offers rich text beside plain text, as Notes shares it.
  case richText
  /// A PNG screenshot file.
  case screenshot
  /// A HEIC photo stored rotated (EXIF orientation 6) with a GPS position, as the camera saves it.
  case heic
  /// A PDF file.
  case pdf
  /// A folder, which the extension lists as left out.
  case folder
  /// Two PNG images in one share.
  case twoImages

  var title: String {
    switch self {
    case .link: "Share a link"
    case .text: "Share plain text"
    case .richText: "Share rich text"
    case .screenshot: "Share a screenshot"
    case .heic: "Share a HEIC photo"
    case .pdf: "Share a PDF"
    case .folder: "Share a folder"
    case .twoImages: "Share two images"
    }
  }

  /// The case named on the command line, if any.
  static var launchCase: ShareCase? {
    UserDefaults.standard.string(forKey: "shareCase").flatMap(ShareCase.init(rawValue:))
  }

  /// Ties a run's content together, so its shares are told from any other.
  static var launchToken: String {
    UserDefaults.standard.string(forKey: "shareToken") ?? "manual"
  }
}
