package codes.noli.mobile.mesh.transport

/**
 * Reads whether a JSON document (RFC 8259, the whole of it, nothing after
 * it) is an object whose top-level [key] holds the literal `true`. Anything
 * malformed, lenient or nested deeper than [MAX_DEPTH] answers false: the
 * forwarded guard is honoured only from an answer any strict reader agrees
 * on. Of repeated keys the last counts, as `JSON.parse` reads it. Android's
 * org.json is lenient (single quotes, unquoted names, trailing text), so it is
 * not used for this; iOS reads the guard with the same rules (`StrictJSON.swift`).
 */
internal object StrictJson {
  const val MAX_DEPTH = 64

  fun topLevelTrue(
    document: String,
    key: String
  ): Boolean =
    try {
      val reader = Reader(document)
      reader.skipSpace()
      val found = reader.objectWithTrue(key)
      reader.skipSpace()
      found && reader.atEnd()
    } catch (error: Malformed) {
      false
    }

  private class Malformed : Exception()

  private class Reader(
    private val text: String
  ) {
    private var index = 0

    fun atEnd() = index == text.length

    fun skipSpace() {
      while (index < text.length && text[index] in " \t\r\n") index += 1
    }

    private fun peek(): Char = if (index < text.length) text[index] else throw Malformed()

    private fun expect(char: Char) {
      if (peek() != char) throw Malformed()
      index += 1
    }

    /** The top-level object; true when [key] maps to the literal true. */
    fun objectWithTrue(key: String): Boolean {
      expect('{')
      var found = false
      skipSpace()
      if (peek() == '}') {
        index += 1
        return false
      }
      while (true) {
        skipSpace()
        val name = string()
        skipSpace()
        expect(':')
        skipSpace()
        val isTrue = text.startsWith("true", index)
        value(1)
        if (name == key) found = isTrue
        skipSpace()
        when (peek()) {
          ',' -> index += 1
          '}' -> {
            index += 1
            return found
          }
          else -> throw Malformed()
        }
      }
    }

    private fun value(depth: Int) {
      if (depth > MAX_DEPTH) throw Malformed()
      when (peek()) {
        '{' -> container('}', depth, named = true)
        '[' -> container(']', depth, named = false)
        '"' -> string()
        't' -> literal("true")
        'f' -> literal("false")
        'n' -> literal("null")
        else -> number()
      }
    }

    private fun container(
      close: Char,
      depth: Int,
      named: Boolean
    ) {
      index += 1
      skipSpace()
      if (peek() == close) {
        index += 1
        return
      }
      while (true) {
        skipSpace()
        if (named) {
          string()
          skipSpace()
          expect(':')
          skipSpace()
        }
        value(depth + 1)
        skipSpace()
        when (peek()) {
          ',' -> index += 1
          close -> {
            index += 1
            return
          }
          else -> throw Malformed()
        }
      }
    }

    private fun literal(word: String) {
      if (!text.startsWith(word, index)) throw Malformed()
      index += word.length
    }

    private fun string(): String {
      expect('"')
      val out = StringBuilder()
      while (true) {
        val char = peek()
        index += 1
        when {
          char == '"' -> return out.toString()
          char == '\\' -> out.append(escape())
          char < ' ' -> throw Malformed()
          else -> out.append(char)
        }
      }
    }

    private fun escape(): Char {
      val char = peek()
      index += 1
      return when (char) {
        '"', '\\', '/' -> char
        'b' -> '\b'
        'f' -> '\u000C'
        'n' -> '\n'
        'r' -> '\r'
        't' -> '\t'
        'u' -> {
          if (index + 4 > text.length) throw Malformed()
          val hex = text.substring(index, index + 4)
          index += 4
          // Exactly four ASCII hex digits: no sign, no other digit forms.
          if (!hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) throw Malformed()
          hex.toInt(16).toChar()
        }
        else -> throw Malformed()
      }
    }

    private fun number() {
      val start = index
      if (peek() == '-') index += 1
      digits(leadingZeroAlone = true)
      if (index < text.length && text[index] == '.') {
        index += 1
        digits(leadingZeroAlone = false)
      }
      if (index < text.length && (text[index] == 'e' || text[index] == 'E')) {
        index += 1
        if (index < text.length && (text[index] == '+' || text[index] == '-')) index += 1
        digits(leadingZeroAlone = false)
      }
      if (index == start) throw Malformed()
    }

    private fun digits(leadingZeroAlone: Boolean) {
      val start = index
      while (index < text.length && text[index] in '0'..'9') index += 1
      if (index == start) throw Malformed()
      if (leadingZeroAlone && text[start] == '0' && index - start > 1) throw Malformed()
    }
  }
}
