// JNI binding of the shared terminal core (../../../../cpp/TerminalCore.h)
// for TerminalNative.kt. Handles are TerminalCore pointers owned by
// TerminalRegistry.kt. Strings cross as real UTF-16 (GetStringRegion /
// NewString), never JNI's modified UTF-8, so emoji and other supplementary
// characters survive both ways.
#include <jni.h>

#include <cstdint>
#include <string>
#include <vector>

#include "TerminalCore.h"

using noli::terminal::Caret;
using noli::terminal::Frame;
using noli::terminal::OverlayCell;
using noli::terminal::ScreenCell;
using noli::terminal::ScreenState;
using noli::terminal::TerminalCore;
using noli::terminal::Theme;

namespace {

TerminalCore* Core(jlong handle) { return reinterpret_cast<TerminalCore*>(static_cast<intptr_t>(handle)); }

void AppendUtf8(std::string& out, uint32_t cp) {
  if (cp < 0x80) {
    out.push_back(static_cast<char>(cp));
  } else if (cp < 0x800) {
    out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp < 0x10000) {
    out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else {
    out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  }
}

/** UTF-16 → UTF-8; a lone surrogate becomes U+FFFD. */
std::string ToUtf8(JNIEnv* env, jstring value) {
  std::string out;
  if (value == nullptr) return out;
  const jsize length = env->GetStringLength(value);
  std::vector<jchar> units(static_cast<size_t>(length));
  env->GetStringRegion(value, 0, length, units.data());
  out.reserve(units.size());
  for (size_t i = 0; i < units.size(); ++i) {
    uint32_t unit = units[i];
    if (unit >= 0xD800 && unit <= 0xDBFF && i + 1 < units.size() && units[i + 1] >= 0xDC00 &&
        units[i + 1] <= 0xDFFF) {
      AppendUtf8(out, 0x10000 + ((unit - 0xD800) << 10) + (units[i + 1] - 0xDC00));
      ++i;
    } else if (unit >= 0xD800 && unit <= 0xDFFF) {
      AppendUtf8(out, 0xFFFD);
    } else {
      AppendUtf8(out, unit);
    }
  }
  return out;
}

/** UTF-8 → UTF-16 units appended to `out`; a malformed byte becomes U+FFFD. */
void AppendUtf16(std::vector<jchar>& out, const std::string& text) {
  size_t i = 0;
  const size_t n = text.size();
  while (i < n) {
    const auto byte = static_cast<unsigned char>(text[i]);
    uint32_t cp = 0;
    size_t length = 0;
    if (byte < 0x80) {
      cp = byte;
      length = 1;
    } else if ((byte & 0xE0) == 0xC0) {
      cp = byte & 0x1F;
      length = 2;
    } else if ((byte & 0xF0) == 0xE0) {
      cp = byte & 0x0F;
      length = 3;
    } else if ((byte & 0xF8) == 0xF0) {
      cp = byte & 0x07;
      length = 4;
    }
    bool valid = length > 0 && i + length <= n;
    for (size_t k = 1; valid && k < length; ++k) {
      const auto next = static_cast<unsigned char>(text[i + k]);
      if ((next & 0xC0) != 0x80) valid = false;
      cp = (cp << 6) | (next & 0x3F);
    }
    if (!valid || cp > 0x10FFFF) {
      out.push_back(0xFFFD);
      ++i;
      continue;
    }
    i += length;
    if (cp >= 0x10000) {
      cp -= 0x10000;
      out.push_back(static_cast<jchar>(0xD800 + (cp >> 10)));
      out.push_back(static_cast<jchar>(0xDC00 + (cp & 0x3FF)));
    } else {
      out.push_back(static_cast<jchar>(cp));
    }
  }
}

jstring ToJava(JNIEnv* env, const std::string& text) {
  std::vector<jchar> units;
  units.reserve(text.size());
  AppendUtf16(units, text);
  return env->NewString(units.data(), static_cast<jsize>(units.size()));
}

uint16_t Clamp16(jint value) { return static_cast<uint16_t>(value < 1 ? 1 : (value > 65535 ? 65535 : value)); }

}  // namespace

extern "C" {

JNIEXPORT jlong JNICALL Java_codes_noli_mobile_terminal_TerminalNative_create(JNIEnv*, jclass, jint cols,
                                                                                jint rows, jint scrollback) {
  auto core = TerminalCore::Create(Clamp16(cols), Clamp16(rows),
                                   static_cast<uint32_t>(scrollback < 0 ? 0 : scrollback));
  return static_cast<jlong>(reinterpret_cast<intptr_t>(core.release()));
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_terminal_TerminalNative_destroy(JNIEnv*, jclass, jlong handle) {
  delete Core(handle);
}

JNIEXPORT jstring JNICALL Java_codes_noli_mobile_terminal_TerminalNative_feed(JNIEnv* env, jclass, jlong handle,
                                                                              jstring data) {
  return ToJava(env, Core(handle)->Feed(ToUtf8(env, data)));
}

JNIEXPORT jstring JNICALL Java_codes_noli_mobile_terminal_TerminalNative_resize(JNIEnv* env, jclass, jlong handle,
                                                                                jint cols, jint rows, jint cell_width,
                                                                                jint cell_height) {
  return ToJava(env, Core(handle)->Resize(Clamp16(cols), Clamp16(rows), static_cast<uint32_t>(cell_width),
                                          static_cast<uint32_t>(cell_height)));
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_terminal_TerminalNative_reset(JNIEnv*, jclass, jlong handle) {
  Core(handle)->Reset();
}

/** [cols, rows, cursorX, cursorLine, screenTop, viewportTop, flags, generation] as native.ts `state`. */
JNIEXPORT jlongArray JNICALL Java_codes_noli_mobile_terminal_TerminalNative_state(JNIEnv* env, jclass,
                                                                                  jlong handle) {
  const ScreenState state = Core(handle)->State();
  const jlong flags = (state.alternate ? 1 : 0) | (state.cursor_visible ? 2 : 0) |
                      (state.application_cursor ? 4 : 0) | (state.bracketed_paste ? 8 : 0) |
                      (state.mouse_tracking ? 16 : 0);
  const jlong values[8] = {state.cols,         state.rows,  state.cursor_x,
                           state.cursor_line,  state.screen_top, state.viewport_top,
                           flags,              static_cast<jlong>(state.generation)};
  jlongArray result = env->NewLongArray(8);
  env->SetLongArrayRegion(result, 0, 8, values);
  return result;
}

/** The cells of an absolute line as {String[] chars, int[] meta}, or null outside the buffer. */
JNIEXPORT jobjectArray JNICALL Java_codes_noli_mobile_terminal_TerminalNative_row(JNIEnv* env, jclass,
                                                                                  jlong handle, jint line) {
  if (line < 0) return nullptr;
  const std::vector<ScreenCell> cells = Core(handle)->Row(static_cast<uint32_t>(line));
  if (cells.empty()) return nullptr;
  jclass string_class = env->FindClass("java/lang/String");
  jobjectArray chars = env->NewObjectArray(static_cast<jsize>(cells.size()), string_class, nullptr);
  std::vector<jint> meta;
  meta.reserve(cells.size() * 4);
  for (size_t i = 0; i < cells.size(); ++i) {
    jstring text = ToJava(env, cells[i].chars);
    env->SetObjectArrayElement(chars, static_cast<jsize>(i), text);
    env->DeleteLocalRef(text);
    meta.push_back(cells[i].width);
    meta.push_back(cells[i].fg);
    meta.push_back(cells[i].bg);
    meta.push_back(static_cast<jint>(cells[i].flags));
  }
  jintArray meta_array = env->NewIntArray(static_cast<jsize>(meta.size()));
  env->SetIntArrayRegion(meta_array, 0, static_cast<jsize>(meta.size()), meta.data());
  jclass object_class = env->FindClass("java/lang/Object");
  jobjectArray result = env->NewObjectArray(2, object_class, nullptr);
  env->SetObjectArrayElement(result, 0, chars);
  env->SetObjectArrayElement(result, 1, meta_array);
  return result;
}

/** `cells` is [line, col, fg, bg, flags, overdue] per cell; `chars` its text (null: unknown). */
JNIEXPORT void JNICALL Java_codes_noli_mobile_terminal_TerminalNative_setOverlay(JNIEnv* env, jclass,
                                                                                 jlong handle, jintArray cells,
                                                                                 jobjectArray chars,
                                                                                 jint caret_line, jint caret_col) {
  const jsize count = env->GetArrayLength(chars);
  std::vector<jint> values(static_cast<size_t>(env->GetArrayLength(cells)));
  env->GetIntArrayRegion(cells, 0, static_cast<jsize>(values.size()), values.data());
  std::vector<OverlayCell> overlay;
  overlay.reserve(static_cast<size_t>(count));
  for (jsize i = 0; i < count && static_cast<size_t>(i) * 6 + 5 < values.size(); ++i) {
    const jint* at = values.data() + static_cast<size_t>(i) * 6;
    if (at[0] < 0 || at[1] < 0) continue;
    OverlayCell cell;
    cell.line = static_cast<uint32_t>(at[0]);
    cell.col = static_cast<uint16_t>(at[1]);
    cell.fg = at[2];
    cell.bg = at[3];
    cell.flags = static_cast<uint32_t>(at[4]);
    cell.overdue = at[5] != 0;
    auto text = static_cast<jstring>(env->GetObjectArrayElement(chars, i));
    if (text != nullptr) {
      cell.chars = ToUtf8(env, text);
      env->DeleteLocalRef(text);
    }
    overlay.push_back(std::move(cell));
  }
  std::optional<Caret> caret;
  if (caret_line >= 0 && caret_col >= 0) caret = Caret{static_cast<uint32_t>(caret_line), static_cast<uint16_t>(caret_col)};
  Core(handle)->SetOverlay(std::move(overlay), caret);
}

/** [foreground, background, cursor, cursorAccent, selection, ansi0..15], 0xRRGGBB. */
JNIEXPORT void JNICALL Java_codes_noli_mobile_terminal_TerminalNative_setTheme(JNIEnv* env, jclass, jlong handle,
                                                                               jintArray colors) {
  std::vector<jint> values(static_cast<size_t>(env->GetArrayLength(colors)));
  env->GetIntArrayRegion(colors, 0, static_cast<jsize>(values.size()), values.data());
  if (values.size() < 5) return;
  Theme theme;
  theme.foreground = static_cast<uint32_t>(values[0]) & 0xFFFFFF;
  theme.background = static_cast<uint32_t>(values[1]) & 0xFFFFFF;
  theme.cursor = static_cast<uint32_t>(values[2]) & 0xFFFFFF;
  theme.cursor_accent = static_cast<uint32_t>(values[3]) & 0xFFFFFF;
  theme.selection = static_cast<uint32_t>(values[4]) & 0xFFFFFF;
  // xterm's defaults where the theme leaves an ANSI colour out.
  static constexpr uint32_t kXterm[16] = {0x2e3436, 0xcc0000, 0x4e9a06, 0xc4a000, 0x3465a4, 0x75507b,
                                          0x06989a, 0xd3d7cf, 0x555753, 0xef2929, 0x8ae234, 0xfce94f,
                                          0x729fcf, 0xad7fa8, 0x34e2e2, 0xeeeeec};
  for (size_t i = 0; i < 16; ++i) {
    theme.ansi[i] = 5 + i < values.size() ? static_cast<uint32_t>(values[5 + i]) & 0xFFFFFF : kXterm[i];
  }
  Core(handle)->SetTheme(theme);
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_terminal_TerminalNative_scrollViewport(JNIEnv*, jclass, jlong handle,
                                                                                     jint delta) {
  Core(handle)->ScrollViewport(delta);
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_terminal_TerminalNative_scrollToBottom(JNIEnv*, jclass,
                                                                                     jlong handle) {
  Core(handle)->ScrollToBottom();
}

JNIEXPORT jboolean JNICALL Java_codes_noli_mobile_terminal_TerminalNative_selectWordAt(JNIEnv*, jclass,
                                                                                       jlong handle, jint x, jint y) {
  if (x < 0 || y < 0) return JNI_FALSE;
  return Core(handle)->SelectWordAt(static_cast<uint16_t>(x), static_cast<uint16_t>(y)) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_terminal_TerminalNative_selectRange(JNIEnv*, jclass, jlong handle,
                                                                                  jint anchor_x, jint anchor_y,
                                                                                  jint x, jint y) {
  const auto clamp = [](jint value) { return static_cast<uint16_t>(value < 0 ? 0 : (value > 65535 ? 65535 : value)); };
  Core(handle)->SelectRange(clamp(anchor_x), clamp(anchor_y), clamp(x), clamp(y));
}

JNIEXPORT void JNICALL Java_codes_noli_mobile_terminal_TerminalNative_clearSelection(JNIEnv*, jclass,
                                                                                     jlong handle) {
  Core(handle)->ClearSelection();
}

JNIEXPORT jboolean JNICALL Java_codes_noli_mobile_terminal_TerminalNative_hasSelection(JNIEnv*, jclass,
                                                                                       jlong handle) {
  return Core(handle)->HasSelection() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jstring JNICALL Java_codes_noli_mobile_terminal_TerminalNative_selectionText(JNIEnv* env, jclass,
                                                                                       jlong handle) {
  const auto text = Core(handle)->SelectionText();
  return text ? ToJava(env, *text) : nullptr;
}

JNIEXPORT jstring JNICALL Java_codes_noli_mobile_terminal_TerminalNative_hyperlinkAt(JNIEnv* env, jclass,
                                                                                     jlong handle, jint x, jint y) {
  if (x < 0 || y < 0) return nullptr;
  const auto uri = Core(handle)->HyperlinkAt(static_cast<uint16_t>(x), static_cast<uint16_t>(y));
  return uri ? ToJava(env, *uri) : nullptr;
}

JNIEXPORT jstring JNICALL Java_codes_noli_mobile_terminal_TerminalNative_visibleText(JNIEnv* env, jclass,
                                                                                     jlong handle) {
  return ToJava(env, Core(handle)->VisibleText());
}

/**
 * The viewport for drawing: int[] meta = [cols, rows, cursorX (-1: none),
 * cursorY, cursorShape, cursorColor, background, generation low 31 bits]
 * then [fg, bg, decorations | width << 16, textStart, textLength] per cell,
 * and one String holding every cell's text at those UTF-16 offsets.
 */
JNIEXPORT jobjectArray JNICALL Java_codes_noli_mobile_terminal_TerminalNative_snapshot(JNIEnv* env, jclass,
                                                                                       jlong handle) {
  const Frame frame = Core(handle)->Snapshot();
  std::vector<jint> meta;
  meta.reserve(8 + frame.cells.size() * 5);
  meta.push_back(frame.cols);
  meta.push_back(frame.rows);
  meta.push_back(frame.cursor ? frame.cursor->first : -1);
  meta.push_back(frame.cursor ? frame.cursor->second : -1);
  meta.push_back(static_cast<jint>(frame.cursor_shape));
  meta.push_back(static_cast<jint>(frame.cursor_color));
  meta.push_back(static_cast<jint>(frame.background));
  meta.push_back(static_cast<jint>(frame.generation & 0x7FFFFFFF));
  std::vector<jchar> text;
  text.reserve(frame.cells.size());
  for (const auto& cell : frame.cells) {
    const auto start = static_cast<jint>(text.size());
    AppendUtf16(text, cell.text);
    meta.push_back(static_cast<jint>(cell.fg));
    meta.push_back(static_cast<jint>(cell.bg));
    meta.push_back(static_cast<jint>(cell.decorations | (static_cast<uint32_t>(cell.width) << 16)));
    meta.push_back(start);
    meta.push_back(static_cast<jint>(text.size()) - start);
  }
  jintArray meta_array = env->NewIntArray(static_cast<jsize>(meta.size()));
  env->SetIntArrayRegion(meta_array, 0, static_cast<jsize>(meta.size()), meta.data());
  jstring texts = env->NewString(text.data(), static_cast<jsize>(text.size()));
  jclass object_class = env->FindClass("java/lang/Object");
  jobjectArray result = env->NewObjectArray(2, object_class, nullptr);
  env->SetObjectArrayElement(result, 0, meta_array);
  env->SetObjectArrayElement(result, 1, texts);
  return result;
}

}  // extern "C"
