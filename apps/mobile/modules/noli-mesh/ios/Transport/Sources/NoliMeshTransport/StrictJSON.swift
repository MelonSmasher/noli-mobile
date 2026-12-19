import Foundation

/// Reads whether a JSON document (RFC 8259, the whole of it, nothing after it) is an object whose
/// top-level `key` holds the literal `true`. Anything malformed, lenient or nested deeper than
/// `maxDepth` answers false, and of repeated keys the last counts, as `JSON.parse` reads it. It is
/// Android's `StrictJson`, so both platforms read the forwarded guard from exactly the same answers.
enum StrictJSON {
    static let maxDepth = 64

    static func topLevelTrue(_ document: String, key: String) -> Bool {
        var reader = Reader(Array(document.utf16))
        do {
            reader.skipSpace()
            let found = try reader.objectWithTrue(Array(key.utf16))
            reader.skipSpace()
            return found && reader.atEnd
        } catch {
            return false
        }
    }

    private struct Malformed: Error {}

    /// UTF-16 code units, as Android's reader sees the text.
    private enum Unit {
        static let quote: UInt16 = 0x22
        static let backslash: UInt16 = 0x5C
        static let slash: UInt16 = 0x2F
        static let colon: UInt16 = 0x3A
        static let comma: UInt16 = 0x2C
        static let openBrace: UInt16 = 0x7B
        static let closeBrace: UInt16 = 0x7D
        static let openBracket: UInt16 = 0x5B
        static let closeBracket: UInt16 = 0x5D
        static let minus: UInt16 = 0x2D
        static let plus: UInt16 = 0x2B
        static let dot: UInt16 = 0x2E
        static let space: UInt16 = 0x20
        static let whitespace: Set<UInt16> = [0x20, 0x09, 0x0D, 0x0A]
        static let zero: UInt16 = 0x30
        static let digits: ClosedRange<UInt16> = 0x30...0x39
        static let exponents: Set<UInt16> = [0x65, 0x45]
    }

    private struct Reader {
        let text: [UInt16]
        var index = 0

        init(_ text: [UInt16]) {
            self.text = text
        }

        var atEnd: Bool { index == text.count }

        mutating func skipSpace() {
            while index < text.count, Unit.whitespace.contains(text[index]) { index += 1 }
        }

        func peek() throws -> UInt16 {
            guard index < text.count else { throw Malformed() }
            return text[index]
        }

        /// The unit at `index`, if any, without failing at the end.
        var current: UInt16? { index < text.count ? text[index] : nil }

        mutating func expect(_ unit: UInt16) throws {
            guard try peek() == unit else { throw Malformed() }
            index += 1
        }

        func starts(with word: String) -> Bool {
            let units = Array(word.utf16)
            return index + units.count <= text.count && Array(text[index..<(index + units.count)]) == units
        }

        mutating func objectWithTrue(_ key: [UInt16]) throws -> Bool {
            try expect(Unit.openBrace)
            var found = false
            skipSpace()
            if try peek() == Unit.closeBrace {
                index += 1
                return false
            }
            while true {
                skipSpace()
                let name = try string()
                skipSpace()
                try expect(Unit.colon)
                skipSpace()
                let isTrue = starts(with: "true")
                try value(depth: 1)
                if name == key { found = isTrue }
                skipSpace()
                if try endOfMember(closing: Unit.closeBrace) { return found }
            }
        }

        /// After a member: true at the container's end, false after a comma.
        mutating func endOfMember(closing: UInt16) throws -> Bool {
            let next = try peek()
            index += 1
            if next == Unit.comma { return false }
            if next == closing { return true }
            throw Malformed()
        }

        mutating func value(depth: Int) throws {
            guard depth <= StrictJSON.maxDepth else { throw Malformed() }
            switch try peek() {
            case Unit.openBrace: try container(closing: Unit.closeBrace, depth: depth, named: true)
            case Unit.openBracket: try container(closing: Unit.closeBracket, depth: depth, named: false)
            case Unit.quote: _ = try string()
            case 0x74: try literal("true")
            case 0x66: try literal("false")
            case 0x6E: try literal("null")
            default: try number()
            }
        }

        mutating func container(closing: UInt16, depth: Int, named: Bool) throws {
            index += 1
            skipSpace()
            if try peek() == closing {
                index += 1
                return
            }
            while true {
                skipSpace()
                if named {
                    _ = try string()
                    skipSpace()
                    try expect(Unit.colon)
                    skipSpace()
                }
                try value(depth: depth + 1)
                skipSpace()
                if try endOfMember(closing: closing) { return }
            }
        }

        mutating func literal(_ word: String) throws {
            guard starts(with: word) else { throw Malformed() }
            index += word.utf16.count
        }

        mutating func string() throws -> [UInt16] {
            try expect(Unit.quote)
            var out: [UInt16] = []
            while true {
                let unit = try peek()
                index += 1
                if unit == Unit.quote { return out }
                if unit == Unit.backslash {
                    out.append(try escape())
                } else {
                    guard unit >= Unit.space else { throw Malformed() }
                    out.append(unit)
                }
            }
        }

        mutating func escape() throws -> UInt16 {
            let unit = try peek()
            index += 1
            switch unit {
            case Unit.quote, Unit.backslash, Unit.slash: return unit
            case 0x62: return 0x08
            case 0x66: return 0x0C
            case 0x6E: return 0x0A
            case 0x72: return 0x0D
            case 0x74: return 0x09
            case 0x75: return try unicodeEscape()
            default: throw Malformed()
            }
        }

        /// `\u` and exactly four ASCII hex digits: no sign, no other digit forms.
        mutating func unicodeEscape() throws -> UInt16 {
            guard index + 4 <= text.count else { throw Malformed() }
            var value: UInt16 = 0
            for unit in text[index..<(index + 4)] {
                guard let digit = Self.hexValue(unit) else { throw Malformed() }
                value = value << 4 | digit
            }
            index += 4
            return value
        }

        static func hexValue(_ unit: UInt16) -> UInt16? {
            switch unit {
            case 0x30...0x39: return unit - 0x30
            case 0x61...0x66: return unit - 0x61 + 10
            case 0x41...0x46: return unit - 0x41 + 10
            default: return nil
            }
        }

        mutating func number() throws {
            let start = index
            if current == Unit.minus { index += 1 }
            try digits(leadingZeroAlone: true)
            if current == Unit.dot {
                index += 1
                try digits(leadingZeroAlone: false)
            }
            if let unit = current, Unit.exponents.contains(unit) {
                index += 1
                if current == Unit.plus || current == Unit.minus { index += 1 }
                try digits(leadingZeroAlone: false)
            }
            guard index != start else { throw Malformed() }
        }

        mutating func digits(leadingZeroAlone: Bool) throws {
            let start = index
            while let unit = current, Unit.digits.contains(unit) { index += 1 }
            guard index != start else { throw Malformed() }
            if leadingZeroAlone && text[start] == Unit.zero && index - start > 1 { throw Malformed() }
        }
    }
}
