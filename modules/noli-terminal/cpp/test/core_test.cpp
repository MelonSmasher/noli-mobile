// Host test of TerminalCore against a host build of libghostty-vt (run.sh).
// It checks the behaviour the predictor's Screen and the renderers rely on,
// in xterm's terms (what desktop's xtermScreen reports for the same output).
#include <cstdio>
#include <cstdlib>
#include <string>

#include "../TerminalCore.h"

using namespace noli::terminal;

static int failures = 0;

#define CHECK(condition)                                                     \
  do {                                                                       \
    if (!(condition)) {                                                      \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, \
                   #condition);                                              \
      ++failures;                                                            \
    }                                                                        \
  } while (0)

#define CHECK_EQ(actual, expected)                                               \
  do {                                                                           \
    auto a_ = (actual);                                                          \
    auto e_ = (expected);                                                        \
    if (!(a_ == e_)) {                                                           \
      std::fprintf(stderr, "%s:%d: CHECK_EQ failed: %s == %s (%s vs %s)\n",      \
                   __FILE__, __LINE__, #actual, #expected,                       \
                   std::to_string(a_).c_str(), std::to_string(e_).c_str());      \
      ++failures;                                                                \
    }                                                                            \
  } while (0)

#define CHECK_STR(actual, expected)                                                \
  do {                                                                             \
    std::string a_ = (actual);                                                     \
    std::string e_ = (expected);                                                   \
    if (a_ != e_) {                                                                \
      std::fprintf(stderr, "%s:%d: CHECK_STR failed: %s: \"%s\" != \"%s\"\n",      \
                   __FILE__, __LINE__, #actual, a_.c_str(), e_.c_str());           \
      ++failures;                                                                  \
    }                                                                              \
  } while (0)

static std::unique_ptr<TerminalCore> make(uint16_t cols = 20, uint16_t rows = 5,
                                          uint32_t scrollback = 100) {
  auto core = TerminalCore::Create(cols, rows, scrollback);
  if (!core) {
    std::fprintf(stderr, "TerminalCore::Create failed\n");
    std::exit(2);
  }
  return core;
}

static std::string text(TerminalCore& core, uint32_t line) {
  std::string out;
  for (const auto& cell : core.Row(line)) out += cell.chars.empty() ? " " : cell.chars;
  while (!out.empty() && out.back() == ' ') out.pop_back();
  return out;
}

static void cursor_and_scrolling() {
  auto core = make();
  auto state = core->State();
  CHECK_EQ(state.cols, 20);
  CHECK_EQ(state.rows, 5);
  CHECK_EQ(state.cursor_line, 0u);
  CHECK_EQ(state.screen_top, 0u);
  core->Feed("hello");
  state = core->State();
  CHECK_EQ(state.cursor_x, 5);
  CHECK_STR(text(*core, 0), "hello");
  // Seven lines on five rows: two scroll into history, like xterm's baseY.
  core->Feed("\r\n1\r\n2\r\n3\r\n4\r\n5\r\n6");
  state = core->State();
  CHECK_EQ(state.screen_top, 2u);
  CHECK_EQ(state.cursor_line, 6u);
  CHECK_EQ(state.viewport_top, 2u);
  CHECK_STR(text(*core, 0), "hello");
  CHECK_STR(text(*core, 6), "6");
  // Outside the buffer: the line below the bottom row and columns past the edge.
  ScreenCell cell;
  CHECK(!core->Cell(7, 0, &cell));
  CHECK(!core->Cell(6, 20, &cell));
  CHECK(core->Row(7).empty());
  CHECK(core->Cell(6, 0, &cell));
  CHECK_STR(cell.chars, "6");
}

static void scrollback_is_bounded() {
  auto core = make(20, 5, 50);
  for (int i = 0; i < 400; ++i) core->Feed("line\r\n");
  auto state = core->State();
  // libghostty-vt trims whole pages, so the bound holds, not an exact count.
  CHECK(state.screen_top < 400u);
  CHECK(state.screen_top >= 50u);
  CHECK_EQ(state.cursor_line, state.screen_top + 4);
}

static void alternate_screen() {
  auto core = make();
  core->Feed("a\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng");
  CHECK_EQ(core->State().screen_top, 2u);
  core->Feed("\x1b[?1049h");
  auto state = core->State();
  CHECK(state.alternate);
  CHECK_EQ(state.screen_top, 0u);
  CHECK_EQ(state.cursor_line, 4u);  // the alternate screen keeps the cursor row and has no history
  core->Feed("\x1b[?1049l");
  state = core->State();
  CHECK(!state.alternate);
  CHECK_EQ(state.screen_top, 2u);
  CHECK_STR(text(*core, 6), "g");
}

static void wide_characters() {
  auto core = make();
  core->Feed("a\xe4\xbd\xa0" "b");  // a 你 b
  ScreenCell cell;
  CHECK(core->Cell(0, 1, &cell));
  CHECK_STR(cell.chars, "\xe4\xbd\xa0");
  CHECK_EQ(cell.width, 2);
  CHECK(core->Cell(0, 2, &cell));
  CHECK_STR(cell.chars, "");
  CHECK_EQ(cell.width, 0);
  CHECK(core->Cell(0, 3, &cell));
  CHECK_STR(cell.chars, "b");
  CHECK_EQ(core->State().cursor_x, 4);
}

static void styles_and_colours() {
  auto core = make();
  core->Feed("\x1b[1;3;4;31;42mA\x1b[0m\x1b[2;7;9;38;5;200;48;2;1;2;3mB\x1b[0m\x1b[8mC\x1b[0mD");
  ScreenCell a, b, c, d;
  CHECK(core->Cell(0, 0, &a));
  CHECK(core->Cell(0, 1, &b));
  CHECK(core->Cell(0, 2, &c));
  CHECK(core->Cell(0, 3, &d));
  CHECK_EQ(a.flags, kBold | kItalic | kUnderline);
  CHECK_EQ(a.fg, 1);
  CHECK_EQ(a.bg, 2);
  CHECK_EQ(b.flags, kDim | kInverse | kStrikethrough);
  CHECK_EQ(b.fg, 200);
  CHECK_EQ(b.bg, kRgbColor | 0x010203);
  CHECK_EQ(c.flags, kConcealed);
  CHECK_EQ(d.flags, 0u);
  CHECK_EQ(d.fg, kDefaultColor);
  CHECK_EQ(d.bg, kDefaultColor);
}

static void modes() {
  auto core = make();
  auto state = core->State();
  CHECK(!state.application_cursor);
  CHECK(!state.bracketed_paste);
  CHECK(!state.mouse_tracking);
  core->Feed("\x1b[?1h\x1b[?2004h\x1b[?1000h");
  state = core->State();
  CHECK(state.application_cursor);
  CHECK(state.bracketed_paste);
  CHECK(state.mouse_tracking);
  core->Feed("\x1b[?1l\x1b[?2004l\x1b[?1000l");
  state = core->State();
  CHECK(!state.application_cursor);
  CHECK(!state.bracketed_paste);
  CHECK(!state.mouse_tracking);
}

static void replies() {
  auto core = make();
  core->Feed("ab");
  CHECK_STR(core->Feed("\x1b[6n"), "\x1b[1;3R");
  CHECK(!core->Feed("\x1b[c").empty());
  // Clipboard, title and notification requests gain nothing.
  CHECK_STR(core->Feed("\x1b]52;c;aGVsbG8=\x07"), "");
  CHECK_STR(core->Feed("\x1b]52;c;?\x07"), "");
  CHECK_STR(core->Feed("\x1b]0;evil title\x07\x1b]9;notify\x07"), "");
}

static void generation_and_reset() {
  auto core = make();
  auto before = core->State().generation;
  core->Feed("x");
  auto fed = core->State().generation;
  CHECK(fed > before);
  core->SetOverlay({OverlayCell{0, 1, std::string("y"), kDefaultColor, kDefaultColor, 0, false}},
                   Caret{0, 2});
  CHECK(core->State().generation > fed);
  core->Reset();
  auto state = core->State();
  CHECK_EQ(state.cursor_x, 0);
  CHECK_STR(text(*core, 0), "");
  auto frame = core->Snapshot();
  // The overlay went with the reset: no cell shows "y".
  bool overlay = false;
  for (const auto& cell : frame.cells) overlay = overlay || cell.text == "y";
  CHECK(!overlay);
}

static void overlay_in_snapshot() {
  auto core = make();
  Theme theme;
  theme.foreground = 0xeeeeee;
  theme.background = 0x111111;
  theme.cursor = 0xff0000;
  theme.cursor_accent = 0x00ff00;
  theme.selection = 0x333333;
  core->SetTheme(theme);
  core->Feed("$ ");
  auto frame = core->Snapshot();
  CHECK(frame.cursor.has_value());
  CHECK_EQ(frame.background, 0x111111u);
  // A predicted "l" at the cursor, underlined because it is overdue, and the caret after it.
  core->SetOverlay({OverlayCell{0, 2, std::string("l"), 1, kDefaultColor, 0, true}}, Caret{0, 3});
  frame = core->Snapshot();
  const auto& predicted = frame.cells[2];
  CHECK_STR(predicted.text, "l");
  CHECK((predicted.decorations & kUnderline) != 0);
  CHECK_EQ(predicted.bg, 0x111111u);
  const auto& caret = frame.cells[3];
  CHECK_EQ(caret.bg, 0xff0000u);
  CHECK_EQ(caret.fg, 0x00ff00u);
  // The real cursor sits under the predicted cell: masked.
  CHECK(!frame.cursor.has_value());
  core->SetOverlay({}, std::nullopt);
  frame = core->Snapshot();
  CHECK(frame.cursor.has_value());
  CHECK_STR(frame.cells[2].text, "");
}

static void resolved_colours() {
  auto core = make();
  Theme theme;
  theme.foreground = 0xffffff;
  theme.background = 0x000000;
  for (int i = 0; i < 16; ++i) theme.ansi[i] = 0x010101u * static_cast<uint32_t>(i + 1);
  core->SetTheme(theme);
  core->Feed("\x1b[1;31mA\x1b[0m\x1b[7mB\x1b[0m\x1b[8mC\x1b[0m\x1b[2mD");
  auto frame = core->Snapshot();
  CHECK_EQ(frame.cells[0].fg, theme.ansi[9]);  // bold red is bright red
  CHECK_EQ(frame.cells[1].fg, 0x000000u);      // inverse
  CHECK_EQ(frame.cells[1].bg, 0xffffffu);
  CHECK_EQ(frame.cells[2].fg, frame.cells[2].bg);  // concealed
  CHECK_EQ(frame.cells[3].fg, 0x808080u);          // faint: 50% towards the background, as CSS color-mix rounds
}

// Kitty's colour protocol (OSC 21) recolours the terminal in libghostty-vt
// (xterm ignores it): default text drawn in the background colour is hidden,
// which is why the app's output scanner treats OSC 21 as a prediction hazard.
static void kitty_colour_protocol_recolours() {
  auto core = make();
  Theme theme;
  theme.foreground = 0xeeeeee;
  theme.background = 0x111111;
  core->SetTheme(theme);
  core->Feed("a");
  CHECK_EQ(core->Snapshot().cells[0].fg, 0xeeeeeeu);
  core->Feed("\x1b]21;foreground=rgb:11/11/11\x1b\\b");
  auto frame = core->Snapshot();
  CHECK_EQ(frame.cells[1].fg, frame.background);
}

static void selection() {
  auto core = make(10, 3);
  core->Feed("hello world");  // soft-wraps after 10 columns
  CHECK(!core->HasSelection());
  CHECK(!core->SelectionText().has_value());
  CHECK(core->SelectWordAt(1, 0));
  CHECK(core->HasSelection());
  CHECK_STR(core->SelectionText().value_or(""), "hello");
  core->SelectRange(0, 0, 0, 1);
  CHECK_STR(core->SelectionText().value_or(""), "hello world");
  auto frame = core->Snapshot();
  CHECK_STR(frame.cells[0].text, "h");
  core->ClearSelection();
  CHECK(!core->HasSelection());
}

static void hyperlinks_and_text() {
  auto core = make();
  core->Feed("\x1b]8;;https://example.com/a\x1b\\link\x1b]8;;\x1b\\ plain");
  CHECK_STR(core->HyperlinkAt(1, 0).value_or(""), "https://example.com/a");
  CHECK(!core->HyperlinkAt(6, 0).has_value());
  auto visible = core->VisibleText();
  CHECK(visible.rfind("link plain", 0) == 0);
}

static void viewport_scroll() {
  auto core = make();
  for (int i = 0; i < 20; ++i) core->Feed("x\r\n");
  auto state = core->State();
  CHECK_EQ(state.viewport_top, state.screen_top);
  core->ScrollViewport(-3);
  CHECK_EQ(core->State().viewport_top, state.screen_top - 3);
  core->ScrollToBottom();
  CHECK_EQ(core->State().viewport_top, state.screen_top);
}

static void resize_reflows() {
  auto core = make(10, 3);
  core->Feed("abcdefghijkl");
  core->Resize(20, 3, 8, 16);
  auto state = core->State();
  CHECK_EQ(state.cols, 20);
  CHECK_STR(text(*core, state.screen_top), "abcdefghijkl");
}

int main() {
  cursor_and_scrolling();
  scrollback_is_bounded();
  alternate_screen();
  wide_characters();
  styles_and_colours();
  modes();
  replies();
  generation_and_reset();
  overlay_in_snapshot();
  resolved_colours();
  kitty_colour_protocol_recolours();
  selection();
  hyperlinks_and_text();
  viewport_scroll();
  resize_reflows();
  if (failures > 0) {
    std::fprintf(stderr, "%d check(s) failed\n", failures);
    return 1;
  }
  std::printf("TerminalCore host test: all checks passed\n");
  return 0;
}
