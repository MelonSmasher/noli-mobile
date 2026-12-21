import CryptoKit
import Foundation

enum SealedFileError: Error, Equatable {
    /// Not a sealed file, cut short, tampered with, or sealed under another key.
    case unreadable
    case ioFailure
}

/// Attachment files encrypted with AES-GCM (CryptoKit) under the vault's file
/// key. Android's `SealedFile.kt` reads and writes the same format:
///
///     file   = "NOLIVF01" data* end
///     data   = record sealing one write or append (kind 0)
///     end    = record sealing the u64be total plaintext length (kind 1)
///     record = u32be length, then `length` bytes: 12-byte nonce, ciphertext, 16-byte tag
///
/// Every record's additional data is the magic, its u32be index and its kind,
/// so records cannot be reordered, moved or retyped. A file is complete only
/// when its last record is an authenticated end record whose length matches
/// the data before it: a file cut at any point, down to the magic alone,
/// does not read. An append verifies and replaces the end record.
enum SealedFile {
    static let magic = Data("NOLIVF01".utf8)

    private struct RecordPosition {
        let offset: UInt64
        let length: Int
        /// Records up to and including this one.
        let count: UInt32
    }
    /// Upper bound for one record (`sealFile` writes `fileRecord`, 4 MiB, per record).
    static let maxRecord = 64 * 1024 * 1024
    private static let overhead = 12 + 16
    private static let dataKind: UInt8 = 0
    private static let endKind: UInt8 = 1

    static func write(_ url: URL, _ bytes: Data, append: Bool, key: SymmetricKey) throws {
        let size = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int
        if append, let size, size > 0 {
            try appendRecords(url, bytes, size: UInt64(size), key: key)
            return
        }
        var file = magic
        var index: UInt32 = 0
        if !bytes.isEmpty {
            file.append(try seal(bytes, index: 0, kind: dataKind, key: key))
            index = 1
        }
        file.append(try seal(lengthBytes(UInt64(bytes.count)), index: index, kind: endKind, key: key))
        do {
            try file.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            throw SealedFileError.ioFailure
        }
    }

    static func read(_ url: URL, key: SymmetricKey) throws -> Data {
        let file: Data
        do {
            file = try Data(contentsOf: url)
        } catch {
            throw SealedFileError.ioFailure
        }
        guard file.starts(with: magic) else { throw SealedFileError.unreadable }
        var plain = Data()
        var offset = file.startIndex + magic.count
        var index: UInt32 = 0
        while offset < file.endIndex {
            let (record, next) = try recordAt(file, offset)
            let isLast = next == file.endIndex
            let opened = try open(record, index: index, kind: isLast ? endKind : dataKind, key: key)
            if isLast {
                guard opened.count == 8, UInt64(plain.count) == bigEndian64(opened) else {
                    throw SealedFileError.unreadable
                }
                return plain
            }
            plain.append(opened)
            offset = next
            index += 1
        }
        // No end record: cut short (or only the magic).
        throw SealedFileError.unreadable
    }

    /// The plaintext each record of `sealFile` holds.
    static let fileRecord = 4 * 1024 * 1024

    /// Seals the whole of `source` into `url`, `fileRecord` bytes per record, so memory stays bounded
    /// by one record. It is written beside `url` and moved into place only once every record and the
    /// end record are in, so a read that fails part way leaves no shorter file.
    static func sealFile(_ source: URL, to url: URL, key: SymmetricKey) throws {
        let part = URL(fileURLWithPath: url.path + ".sealing")
        do {
            let input: FileHandle
            do {
                input = try FileHandle(forReadingFrom: source)
            } catch {
                throw SealedFileError.ioFailure
            }
            defer { try? input.close() }
            guard
                FileManager.default.createFile(
                    atPath: part.path, contents: magic,
                    attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]),
                let output = try? FileHandle(forWritingTo: part)
            else {
                throw SealedFileError.ioFailure
            }
            defer { try? output.close() }
            try output.seekToEnd()
            var index: UInt32 = 0
            var total: UInt64 = 0
            while true {
                let more: Bool = try autoreleasepool {
                    // Nil is the end of the file; a failed read throws.
                    let chunk = try input.read(upToCount: fileRecord) ?? Data()
                    if chunk.isEmpty { return false }
                    try output.write(contentsOf: try seal(chunk, index: index, kind: dataKind, key: key))
                    index += 1
                    total += UInt64(chunk.count)
                    // Only an empty read ends the file: a short one never ends it early.
                    return true
                }
                if !more { break }
            }
            try output.write(contentsOf: try seal(lengthBytes(total), index: index, kind: endKind, key: key))
            try output.synchronize()
            // rename(2) replaces an earlier seal in one step: it is never gone without its successor.
            guard rename(part.path, url.path) == 0 else { throw SealedFileError.ioFailure }
        } catch let error as SealedFileError {
            try? FileManager.default.removeItem(at: part)
            throw error
        } catch {
            try? FileManager.default.removeItem(at: part)
            throw SealedFileError.ioFailure
        }
    }

    /// Decrypts `url` into `destination` one record at a time, so memory stays bounded by one record
    /// whatever the file's size. `destination` is replaced; after a failure it may hold part of the
    /// plaintext, and the caller deletes it.
    static func restore(_ url: URL, to destination: URL, key: SymmetricKey) throws {
        let input: FileHandle
        let size: UInt64
        do {
            input = try FileHandle(forReadingFrom: url)
            size = try input.seekToEnd()
            try input.seek(toOffset: 0)
        } catch {
            throw SealedFileError.ioFailure
        }
        defer { try? input.close() }
        guard (try? input.read(upToCount: magic.count)) == magic else { throw SealedFileError.unreadable }
        guard FileManager.default.createFile(atPath: destination.path, contents: nil),
            let output = try? FileHandle(forWritingTo: destination)
        else {
            throw SealedFileError.ioFailure
        }
        defer { try? output.close() }
        var offset = UInt64(magic.count)
        var index: UInt32 = 0
        var total: UInt64 = 0
        while offset < size {
            let done: Bool = try autoreleasepool {
                guard size - offset >= 4, let header = try? input.read(upToCount: 4), header.count == 4 else {
                    throw SealedFileError.unreadable
                }
                let length = Int(bigEndian(header))
                let start = offset + 4
                guard length >= overhead, length <= maxRecord + overhead, size - start >= UInt64(length),
                    let record = try? input.read(upToCount: length), record.count == length
                else {
                    throw SealedFileError.unreadable
                }
                let isLast = start + UInt64(length) == size
                let opened = try open(record, index: index, kind: isLast ? endKind : dataKind, key: key)
                if isLast {
                    guard opened.count == 8, total == bigEndian64(opened) else { throw SealedFileError.unreadable }
                    return true
                }
                do {
                    try output.write(contentsOf: opened)
                } catch {
                    throw SealedFileError.ioFailure
                }
                total += UInt64(opened.count)
                offset = start + UInt64(length)
                index += 1
                return false
            }
            if done {
                do {
                    try output.synchronize()
                } catch {
                    throw SealedFileError.ioFailure
                }
                return
            }
        }
        // No end record: cut short (or only the magic).
        throw SealedFileError.unreadable
    }

    /// The record starting at `offset` and the offset after it.
    private static func recordAt(_ file: Data, _ offset: Data.Index) throws -> (Data, Data.Index) {
        guard file.endIndex - offset >= 4 else { throw SealedFileError.unreadable }
        let length = Int(bigEndian(file[offset..<offset + 4]))
        let start = offset + 4
        guard length >= overhead, length <= maxRecord + overhead, file.endIndex - start >= length else {
            throw SealedFileError.unreadable
        }
        return (file[start..<start + length], start + length)
    }

    private static func open(_ record: Data, index: UInt32, kind: UInt8, key: SymmetricKey) throws -> Data {
        do {
            let box = try AES.GCM.SealedBox(combined: record)
            return try AES.GCM.open(box, using: key, authenticating: additionalData(index, kind))
        } catch {
            throw SealedFileError.unreadable
        }
    }

    private static func seal(_ bytes: Data, index: UInt32, kind: UInt8, key: SymmetricKey) throws -> Data {
        guard bytes.count <= maxRecord else { throw SealedFileError.ioFailure }
        guard let combined = try? AES.GCM.seal(bytes, using: key, authenticating: additionalData(index, kind))
            .combined
        else {
            throw SealedFileError.ioFailure
        }
        var record = Data()
        withUnsafeBytes(of: UInt32(combined.count).bigEndian) { record.append(contentsOf: $0) }
        record.append(combined)
        return record
    }

    /// Verifies the end record, then replaces it with a data record for
    /// `bytes` and a new end record. Reads only the record headers and the end
    /// record. A crash between the two writes leaves a file without an end
    /// record, which does not read (the attachment store then drops it).
    private static func appendRecords(_ url: URL, _ bytes: Data, size: UInt64, key: SymmetricKey) throws {
        let handle: FileHandle
        do {
            handle = try FileHandle(forUpdating: url)
        } catch {
            throw SealedFileError.ioFailure
        }
        defer { try? handle.close() }
        let last = try lastRecord(handle, size: size)
        let endIndex = last.count - 1
        do {
            try handle.seek(toOffset: last.offset + 4)
        } catch {
            throw SealedFileError.ioFailure
        }
        guard let record = try? handle.read(upToCount: last.length), record.count == last.length else {
            throw SealedFileError.unreadable
        }
        let total = try open(record, index: endIndex, kind: endKind, key: key)
        guard total.count == 8 else { throw SealedFileError.unreadable }
        var tail = try seal(bytes, index: endIndex, kind: dataKind, key: key)
        tail.append(try seal(lengthBytes(bigEndian64(total) + UInt64(bytes.count)), index: endIndex + 1,
                             kind: endKind, key: key))
        do {
            try handle.truncate(atOffset: last.offset)
            try handle.write(contentsOf: tail)
            try handle.synchronize()
        } catch {
            throw SealedFileError.ioFailure
        }
    }

    /// Walks the record headers (without decrypting): the last record's
    /// offset and length, and how many records there are.
    private static func lastRecord(_ handle: FileHandle, size: UInt64) throws -> RecordPosition {
        guard (try? handle.read(upToCount: magic.count)) == magic else { throw SealedFileError.unreadable }
        var position = UInt64(magic.count)
        var last: RecordPosition?
        var count: UInt32 = 0
        while position < size {
            guard let header = try? handle.read(upToCount: 4), header.count == 4 else {
                throw SealedFileError.unreadable
            }
            let length = Int(bigEndian(header))
            guard length >= overhead, length <= maxRecord + overhead, position + 4 + UInt64(length) <= size else {
                throw SealedFileError.unreadable
            }
            count += 1
            last = RecordPosition(offset: position, length: length, count: count)
            position += 4 + UInt64(length)
            do {
                try handle.seek(toOffset: position)
            } catch {
                throw SealedFileError.ioFailure
            }
        }
        guard let last else { throw SealedFileError.unreadable }
        return last
    }

    private static func additionalData(_ index: UInt32, _ kind: UInt8) -> Data {
        var data = magic
        withUnsafeBytes(of: index.bigEndian) { data.append(contentsOf: $0) }
        data.append(kind)
        return data
    }

    private static func lengthBytes(_ value: UInt64) -> Data {
        withUnsafeBytes(of: value.bigEndian) { Data($0) }
    }

    private static func bigEndian(_ bytes: Data) -> UInt32 {
        bytes.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    }

    private static func bigEndian64(_ bytes: Data) -> UInt64 {
        bytes.reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
    }
}
