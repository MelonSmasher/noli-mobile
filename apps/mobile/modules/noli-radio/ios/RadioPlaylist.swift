import Foundation

/// A station URL that names its stream in a playlist (PLS or M3U), read by the radio itself so
/// the request for it goes over the same cookie-free session. HLS also uses M3U, but lists media
/// segments, not a stream: the radio does not play it.
enum RadioPlaylist {
    /// The most of a playlist read before giving up on it.
    static let maxBytes = 64 << 10
    /// Playlists followed before a stream: one that names another playlist gets one more.
    static let maxHops = 2

    enum Contents: Equatable {
        case stream(URL)
        case hls
        case empty
    }

    /// The first stream a PLS (`File1=…`) or M3U playlist lists.
    static func read(_ text: String) -> Contents {
        let text = text.hasPrefix("\u{FEFF}") ? String(text.dropFirst()) : text
        let lines = text.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        if lines.contains(where: { $0.uppercased().hasPrefix("#EXT-X-") }) { return .hls }
        if lines.first?.lowercased() == "[playlist]" {
            let entries = lines.compactMap { line -> (Int, URL)? in
                guard line.lowercased().hasPrefix("file"), let equals = line.firstIndex(of: "="),
                      let index = Int(line[line.index(line.startIndex, offsetBy: 4)..<equals]),
                      let url = streamURL(String(line[line.index(after: equals)...]))
                else { return nil }
                return (index, url)
            }
            return preferred(entries.sorted { $0.0 < $1.0 }.map(\.1))
        }
        return preferred(lines.filter { !$0.hasPrefix("#") }.compactMap(streamURL))
    }

    /// The first HTTPS stream, the only kind the radio plays, else the first stream at all.
    private static func preferred(_ streams: [URL]) -> Contents {
        guard let first = streams.first else { return .empty }
        return .stream(streams.first { $0.scheme?.lowercased() == "https" } ?? first)
    }

    private static func streamURL(_ text: String) -> URL? {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespaces)),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              url.host != nil
        else { return nil }
        return url
    }
}
