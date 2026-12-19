package codes.noli.mobile.vault

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Not a sealed file, cut short, tampered with, or sealed under another key. */
class SealedFileUnreadable(
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

/**
 * Attachment files encrypted with AES-GCM (javax.crypto) under the vault's
 * file key, in the format iOS's `SealedFile.swift` reads and writes:
 *
 *     file   = "NOLIVF01" data* end
 *     data   = record sealing one write or append (kind 0)
 *     end    = record sealing the u64be total plaintext length (kind 1)
 *     record = u32be length, then `length` bytes: 12-byte nonce, ciphertext, 16-byte tag
 *
 * Every record's additional data is the magic, its u32be index and its kind,
 * so records cannot be reordered, moved or retyped. A file is complete only
 * when its last record is an authenticated end record whose length matches
 * the data before it: a file cut at any point, down to the magic alone, does
 * not read. An append verifies and replaces the end record.
 */
object SealedFile {
    val MAGIC = "NOLIVF01".toByteArray(Charsets.US_ASCII)
    const val MAX_RECORD = 64 * 1024 * 1024
    private const val NONCE = 12
    private const val TAG_BITS = 128
    private const val OVERHEAD = NONCE + TAG_BITS / 8
    private const val LENGTH_BYTES = Long.SIZE_BYTES
    private const val DATA_KIND: Byte = 0
    private const val END_KIND: Byte = 1
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    fun write(
        file: File,
        bytes: ByteArray,
        append: Boolean,
        key: ByteArray,
    ) {
        if (append && file.length() > 0) {
            appendRecords(file, bytes, key)
            return
        }
        val part = File(file.path + ".sealing")
        FileOutputStream(part).use { out ->
            out.write(MAGIC)
            var index = 0
            if (bytes.isNotEmpty()) {
                out.write(seal(bytes, index, DATA_KIND, key))
                index = 1
            }
            out.write(seal(lengthBytes(bytes.size.toLong()), index, END_KIND, key))
            out.fd.sync()
        }
        if (!part.renameTo(file)) throw IOException("could not replace ${file.name}")
    }

    @Suppress("ThrowsCount") // One reason per way a file can be malformed or cut.
    fun read(
        file: File,
        key: ByteArray,
    ): ByteArray {
        val bytes = file.readBytes()
        if (bytes.size < MAGIC.size || !bytes.copyOfRange(0, MAGIC.size).contentEquals(MAGIC)) {
            throw SealedFileUnreadable("not a sealed file")
        }
        val plain = ByteArrayOutputStream()
        var offset = MAGIC.size
        var index = 0
        while (offset < bytes.size) {
            val length = recordLength(bytes, offset)
            val start = offset + Int.SIZE_BYTES
            val last = start + length == bytes.size
            val opened = open(bytes, start, length, additionalData(index, if (last) END_KIND else DATA_KIND), key)
            if (last) {
                if (opened.size != LENGTH_BYTES || ByteBuffer.wrap(opened).long != plain.size().toLong()) {
                    throw SealedFileUnreadable("end record does not match")
                }
                return plain.toByteArray()
            }
            plain.write(opened)
            offset = start + length
            index += 1
        }
        throw SealedFileUnreadable("no end record")
    }

    /** The plaintext each record of [sealFile] holds. */
    const val FILE_RECORD = 4 * 1024 * 1024

    /**
     * Seals the whole of [source] into [file], [FILE_RECORD] bytes per record, so memory stays
     * bounded by one record. It is written beside [file] and renamed into place only once every
     * record and the end record are in, so a read that fails part way leaves no shorter file.
     */
    fun sealFile(
        source: File,
        file: File,
        key: ByteArray,
    ) {
        val part = File(file.path + ".sealing")
        try {
            FileInputStream(source).use { input ->
                FileOutputStream(part).use { out ->
                    out.write(MAGIC)
                    val buffer = ByteArray(FILE_RECORD)
                    var index = 0
                    var total = 0L
                    while (true) {
                        var filled = 0
                        while (filled < buffer.size) {
                            val read = input.read(buffer, filled, buffer.size - filled)
                            if (read < 0) break
                            filled += read
                        }
                        if (filled == 0) break
                        out.write(seal(buffer.copyOf(filled), index, DATA_KIND, key))
                        index += 1
                        total += filled
                        if (filled < buffer.size) break
                    }
                    out.write(seal(lengthBytes(total), index, END_KIND, key))
                    out.fd.sync()
                }
            }
            if (!part.renameTo(file)) throw IOException("could not replace ${file.name}")
        } catch (error: Exception) {
            part.delete()
            throw error
        }
    }

    /**
     * Decrypts [file] into [output] one record at a time, so memory stays bounded by one record
     * whatever the file's size. [output] is replaced; after a failure it may hold part of the
     * plaintext, and the caller deletes it.
     */
    @Suppress("ThrowsCount") // One reason per way a file can be malformed or cut.
    fun restore(
        file: File,
        output: File,
        key: ByteArray,
    ) {
        RandomAccessFile(file, "r").use { io ->
            val size = io.length()
            val magic = ByteArray(MAGIC.size)
            if (size < MAGIC.size || io.read(magic) != MAGIC.size || !magic.contentEquals(MAGIC)) {
                throw SealedFileUnreadable("not a sealed file")
            }
            FileOutputStream(output).use { out ->
                var offset = MAGIC.size.toLong()
                var index = 0
                var total = 0L
                while (offset < size) {
                    if (size - offset < Int.SIZE_BYTES) throw SealedFileUnreadable("cut short")
                    val length = io.readInt()
                    val start = offset + Int.SIZE_BYTES
                    if (length < OVERHEAD || length > MAX_RECORD + OVERHEAD || size - start < length) {
                        throw SealedFileUnreadable("bad record length")
                    }
                    val record = ByteArray(length)
                    io.readFully(record)
                    val last = start + length == size
                    val opened = open(record, 0, length, additionalData(index, if (last) END_KIND else DATA_KIND), key)
                    if (last) {
                        if (opened.size != LENGTH_BYTES || ByteBuffer.wrap(opened).long != total) {
                            throw SealedFileUnreadable("end record does not match")
                        }
                        out.fd.sync()
                        return
                    }
                    out.write(opened)
                    total += opened.size
                    offset = start + length
                    index += 1
                }
                throw SealedFileUnreadable("no end record")
            }
        }
    }

    /** The length of the record whose header starts at [offset], checked against the file. */
    private fun recordLength(
        bytes: ByteArray,
        offset: Int,
    ): Int {
        if (bytes.size - offset < Int.SIZE_BYTES) throw SealedFileUnreadable("cut short")
        val length = ByteBuffer.wrap(bytes, offset, Int.SIZE_BYTES).int
        val available = bytes.size - offset - Int.SIZE_BYTES
        if (length < OVERHEAD || length > MAX_RECORD + OVERHEAD || available < length) {
            throw SealedFileUnreadable("bad record length")
        }
        return length
    }

    private fun open(
        bytes: ByteArray,
        start: Int,
        length: Int,
        aad: ByteArray,
        key: ByteArray,
    ): ByteArray =
        try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, bytes, start, NONCE))
            cipher.updateAAD(aad)
            cipher.doFinal(bytes, start + NONCE, length - NONCE)
        } catch (error: GeneralSecurityException) {
            throw SealedFileUnreadable(error.javaClass.simpleName, error)
        }

    private fun seal(
        bytes: ByteArray,
        index: Int,
        kind: Byte,
        key: ByteArray,
    ): ByteArray {
        if (bytes.size > MAX_RECORD) throw IOException("record too large")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"))
        cipher.updateAAD(additionalData(index, kind))
        val nonce = cipher.iv
        check(nonce.size == NONCE) { "unexpected GCM nonce length" }
        val sealed = cipher.doFinal(bytes)
        return ByteBuffer
            .allocate(Int.SIZE_BYTES + NONCE + sealed.size)
            .putInt(NONCE + sealed.size)
            .put(nonce)
            .put(sealed)
            .array()
    }

    /**
     * Verifies the end record, then replaces it with a data record for
     * [bytes] and a new end record. Reads only the record headers and the end
     * record. A crash between truncating and writing leaves a file without an
     * end record, which does not read.
     */
    private fun appendRecords(
        file: File,
        bytes: ByteArray,
        key: ByteArray,
    ) {
        RandomAccessFile(file, "rw").use { io ->
            val (offset, length, count) = lastRecord(io)
            val record = ByteArray(length)
            io.seek(offset + Int.SIZE_BYTES)
            io.readFully(record)
            val endIndex = count - 1
            val total = open(record, 0, length, additionalData(endIndex, END_KIND), key)
            if (total.size != LENGTH_BYTES) throw SealedFileUnreadable("end record does not match")
            val sum = ByteBuffer.wrap(total).long + bytes.size
            val tail = seal(bytes, endIndex, DATA_KIND, key) + seal(lengthBytes(sum), endIndex + 1, END_KIND, key)
            io.setLength(offset)
            io.seek(offset)
            io.write(tail)
            io.fd.sync()
        }
    }

    /** The last record's offset and length and the number of records, from the headers alone. */
    @Suppress("ThrowsCount") // One reason per way a file can be malformed or cut.
    private fun lastRecord(io: RandomAccessFile): Triple<Long, Int, Int> {
        val magic = ByteArray(MAGIC.size)
        if (io.read(magic) != MAGIC.size || !magic.contentEquals(MAGIC)) {
            throw SealedFileUnreadable("not a sealed file")
        }
        val size = io.length()
        var position = MAGIC.size.toLong()
        var last: Triple<Long, Int, Int>? = null
        var count = 0
        while (position < size) {
            if (size - position < Int.SIZE_BYTES) throw SealedFileUnreadable("cut short")
            io.seek(position)
            val length = io.readInt()
            if (length < OVERHEAD || length > MAX_RECORD + OVERHEAD || position + Int.SIZE_BYTES + length > size) {
                throw SealedFileUnreadable("bad record length")
            }
            count += 1
            last = Triple(position, length, count)
            position += Int.SIZE_BYTES + length
        }
        return last ?: throw SealedFileUnreadable("no records")
    }

    private fun lengthBytes(value: Long): ByteArray = ByteBuffer.allocate(LENGTH_BYTES).putLong(value).array()

    private fun additionalData(
        index: Int,
        kind: Byte,
    ): ByteArray =
        ByteBuffer
            .allocate(MAGIC.size + Int.SIZE_BYTES + 1)
            .put(MAGIC)
            .putInt(index)
            .put(kind)
            .array()
}
