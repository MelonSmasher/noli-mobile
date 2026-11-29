// The terminal state both platforms render: one libghostty-vt terminal per
// PTY, the predictive-echo overlay drawn over it, and the selection.
// The JavaScript side reads the predictor's `Screen` from
// here (`State`, `Row`) and the platform view draws `Snapshot`, so the screen
// the predictor reasons about is the one on the glass by construction.
//
// Every member is thread-safe: the JavaScript thread feeds output and sets
// the overlay, the UI thread snapshots, resizes, scrolls and selects. One
// mutex guards the terminal; no call blocks on I/O.
#pragma once

#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace noli::terminal {

// `ScreenCell.flags` bits, as @melonsmasher/noli-presentation's
// `terminal-overlay` defines them (BOLD..BLINK; DIM and CONCEALED are its
// exported constants).
enum CellFlag : uint32_t {
  kBold = 1,
  kItalic = 2,
  kUnderline = 4,
  kInverse = 8,
  kDim = 16,
  kConcealed = 32,
  kStrikethrough = 64,
  kOverline = 128,
  kBlink = 256,
};

// `ScreenCell.fg`/`bg`: the default colour, a palette index 0-255, or
// `kRgbColor | 0xRRGGBB` (presentation's DEFAULT_COLOR and RGB_COLOR).
constexpr int32_t kDefaultColor = -1;
constexpr int32_t kRgbColor = 1 << 24;

// What the predictor's `Screen` reads, in xterm's coordinates: lines are
// absolute buffer lines (0 is the oldest retained scrollback line; the
// active screen starts at `screen_top`), so they stay put while output
// scrolls.
struct ScreenState {
  uint16_t cols = 0;
  uint16_t rows = 0;
  uint16_t cursor_x = 0;
  // screen_top + the cursor's row in the active area.
  uint32_t cursor_line = 0;
  // Scrollback rows above the active area (xterm `buffer.active.baseY`);
  // 0 on the alternate screen, which has no scrollback.
  uint32_t screen_top = 0;
  // Absolute line at the top of the viewport (differs from screen_top while
  // the user scrolls back).
  uint32_t viewport_top = 0;
  bool alternate = false;
  bool cursor_visible = true;
  // DECCKM (DEC mode 1): arrows send ESC O A-D.
  bool application_cursor = false;
  // Bracketed paste (DEC mode 2004).
  bool bracketed_paste = false;
  // Any mouse reporting mode (9, 1000, 1002, 1003).
  bool mouse_tracking = false;
  // Bumped by every change that can alter State, Row or Snapshot.
  uint64_t generation = 0;
};

// One cell as xterm's `IBufferCell` reports it.
struct ScreenCell {
  // The grapheme as UTF-8; "" for an empty cell and for the spacer
  // behind a wide character.
  std::string chars;
  // 1, 2 for a wide character's first cell, 0 for its spacer.
  uint8_t width = 1;
  int32_t fg = kDefaultColor;
  int32_t bg = kDefaultColor;
  uint32_t flags = 0;
};

// The predictor's `OverlayCell`: drawn opaque over the cell at an absolute
// line, in the style of `like`.
struct OverlayCell {
  uint32_t line = 0;
  uint16_t col = 0;
  // `null` in JavaScript (the cell will change but its content is unknown):
  // drawn blank in the cell's style.
  std::optional<std::string> chars;
  int32_t fg = kDefaultColor;
  int32_t bg = kDefaultColor;
  uint32_t flags = 0;
  // Underlined: the echo is late.
  bool overdue = false;
};

struct Caret {
  uint32_t line = 0;
  uint16_t col = 0;
};

// 0xRRGGBB colours.
struct Theme {
  uint32_t foreground = 0xffffff;
  uint32_t background = 0x000000;
  uint32_t cursor = 0xffffff;
  // Text drawn under a block cursor (xterm `cursorAccent`).
  uint32_t cursor_accent = 0x000000;
  uint32_t selection = 0x444444;
  // Palette indexes 0-15; 16-255 are xterm's cube and grey ramp.
  uint32_t ansi[16] = {};
};

// One cell of the viewport, resolved for drawing: colours are final
// (inverse, faint, bold-is-bright, concealed, selection, the overlay and the
// caret applied), so a renderer only draws text and decorations.
struct FrameCell {
  std::string text;
  uint32_t fg = 0;  // 0xRRGGBB
  uint32_t bg = 0;  // 0xRRGGBB
  // kBold, kItalic, kUnderline, kStrikethrough, kOverline (others resolved).
  uint32_t decorations = 0;
  uint8_t width = 1;
};

enum class CursorShape : uint8_t { kBlock = 0, kBar = 1, kUnderline = 2, kHollowBlock = 3 };

struct Frame {
  uint16_t cols = 0;
  uint16_t rows = 0;
  // rows * cols, row-major, top viewport row first.
  std::vector<FrameCell> cells;
  // The real cursor, in viewport cells; absent when hidden, scrolled out of
  // view, or masked by the overlay (a predicted cell or the caret covers it).
  // A block cursor's cells are already coloured in `cells` (cursor_accent on
  // the cursor colour); renderers draw only the bar, underline and hollow shapes.
  std::optional<std::pair<uint16_t, uint16_t>> cursor;  // {x, y}
  CursorShape cursor_shape = CursorShape::kBlock;
  uint32_t cursor_color = 0xffffff;
  uint32_t background = 0x000000;
  uint64_t generation = 0;
};

class TerminalCore {
 public:
  // nullptr when libghostty-vt refuses (out of memory). `scrollback_lines`
  // bounds history by lines (desktop xterm keeps 5000).
  static std::unique_ptr<TerminalCore> Create(uint16_t cols, uint16_t rows,
                                              uint32_t scrollback_lines);
  ~TerminalCore();
  TerminalCore(const TerminalCore&) = delete;
  TerminalCore& operator=(const TerminalCore&) = delete;

  // Parses remote output (decoded UTF-8, as the stream carries it). Returns
  // what the terminal answers to queries in it (device attributes, cursor
  // position reports, mode reports), to be sent to the PTY as input.
  // Clipboard (OSC 52), title and notification sequences gain nothing:
  // no callback is installed for them.
  std::string Feed(std::string_view utf8);

  // Resizes the grid with reflow; returns any in-band size report (mode 2048).
  std::string Resize(uint16_t cols, uint16_t rows, uint32_t cell_width_px,
                     uint32_t cell_height_px);

  // Full reset (RIS), as before replaying a `reset` item: also clears the
  // overlay and the selection and scrolls to the bottom. Keeps the theme.
  void Reset();

  ScreenState State();
  // The cell at an absolute line; false outside the buffer (including the
  // line below the bottom row and columns >= cols).
  bool Cell(uint32_t line, uint16_t col, ScreenCell* out);
  // Every cell of an absolute line; empty outside the buffer.
  std::vector<ScreenCell> Row(uint32_t line);

  // Replaces the predictive-echo overlay (empty cells and no caret clear it).
  void SetOverlay(std::vector<OverlayCell> cells, std::optional<Caret> caret);
  void SetTheme(const Theme& theme);

  // Viewport scrolling through history; negative is up.
  void ScrollViewport(int32_t delta_rows);
  void ScrollToBottom();

  // Selection in viewport cell coordinates.
  bool SelectWordAt(uint16_t x, uint16_t y);
  // From the anchor cell to (x, y), both viewport cells, in reading order.
  void SelectRange(uint16_t anchor_x, uint16_t anchor_y, uint16_t x, uint16_t y);
  bool SelectAll();
  void ClearSelection();
  bool HasSelection();
  // Plain text, soft wraps joined, trailing blanks trimmed; nullopt without a selection.
  std::optional<std::string> SelectionText();
  // The OSC 8 hyperlink URI under a viewport cell, if any.
  std::optional<std::string> HyperlinkAt(uint16_t x, uint16_t y);
  // The viewport as plain text, one line per row (accessibility).
  std::string VisibleText();

  Frame Snapshot();

 private:
  TerminalCore();
  struct Impl;
  std::unique_ptr<Impl> impl_;
  std::mutex mutex_;
};

}  // namespace noli::terminal
