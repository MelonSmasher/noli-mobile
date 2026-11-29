// TerminalCore on libghostty-vt. See TerminalCore.h for the
// coordinate, colour and threading contract.
//
// Reads go through two libghostty-vt paths: grid references in screen
// coordinates for the predictor's `Screen` (State, Cell, Row: any absolute
// line, including scrollback) and the render state for the viewport
// (Snapshot, VisibleText). Colours are resolved here, once for both
// platforms, the way the desktop overlay painter
// (@melonsmasher/noli-presentation `xterm/terminal-overlay.js`) resolves them.
#include "TerminalCore.h"

#include <ghostty/vt.h>

#include <array>
#include <utility>

namespace noli::terminal {
namespace {

// xterm's built-in ANSI colours (the painter's `ANSI`), until SetTheme.
constexpr std::array<uint32_t, 16> kXtermAnsi = {
    0x2e3436, 0xcc0000, 0x4e9a06, 0xc4a000, 0x3465a4, 0x75507b, 0x06989a, 0xd3d7cf,
    0x555753, 0xef2929, 0x8ae234, 0xfce94f, 0x729fcf, 0xad7fa8, 0x34e2e2, 0xeeeeec,
};
constexpr std::array<uint32_t, 6> kCube = {0, 95, 135, 175, 215, 255};

// DA1 answer: a VT220 with ANSI colour (CSI ? 62 ; 22 c). No clipboard (52):
// OSC 52 is ignored here.
constexpr uint16_t kDeviceFeatures[] = {GHOSTTY_DA_FEATURE_ANSI_COLOR};

Theme DefaultTheme() {
  Theme theme;
  for (size_t i = 0; i < kXtermAnsi.size(); ++i) theme.ansi[i] = kXtermAnsi[i];
  return theme;
}

uint32_t ToRgb(GhosttyColorRgb color) {
  return (uint32_t{color.r} << 16) | (uint32_t{color.g} << 8) | uint32_t{color.b};
}

GhosttyColorRgb ToGhostty(uint32_t rgb) {
  return GhosttyColorRgb{static_cast<uint8_t>((rgb >> 16) & 0xff),
                         static_cast<uint8_t>((rgb >> 8) & 0xff),
                         static_cast<uint8_t>(rgb & 0xff)};
}

// CSS `color-mix(in srgb, a 50%, b)`, per channel, rounded.
uint32_t MixHalf(uint32_t a, uint32_t b) {
  uint32_t out = 0;
  for (int shift = 0; shift <= 16; shift += 8) {
    const uint32_t channel = (((a >> shift) & 0xff) + ((b >> shift) & 0xff) + 1) / 2;
    out |= channel << shift;
  }
  return out;
}

// xterm's 256-colour palette: the theme's 0-15, the 6x6x6 cube, the grey ramp.
uint32_t XtermPalette(const Theme& theme, int index) {
  if (index < 16) return theme.ansi[index] & 0xffffff;
  if (index < 232) {
    const int cube = index - 16;
    return (kCube[cube / 36] << 16) | (kCube[(cube / 6) % 6] << 8) | kCube[cube % 6];
  }
  const uint32_t level = 8 + 10 * static_cast<uint32_t>(index - 232);
  return level * 0x010101;
}

void AppendUtf8(std::string& out, uint32_t cp) {
  if (cp < 0x80) {
    out.push_back(static_cast<char>(cp));
  } else if (cp < 0x800) {
    out.push_back(static_cast<char>(0xc0 | (cp >> 6)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
  } else if (cp < 0x10000) {
    out.push_back(static_cast<char>(0xe0 | (cp >> 12)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
  } else {
    out.push_back(static_cast<char>(0xf0 | (cp >> 18)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3f)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
  }
}

int32_t StyleColor(const GhosttyStyleColor& color) {
  switch (color.tag) {
    case GHOSTTY_STYLE_COLOR_PALETTE:
      return color.value.palette;
    case GHOSTTY_STYLE_COLOR_RGB:
      return kRgbColor | static_cast<int32_t>(ToRgb(color.value.rgb));
    default:
      return kDefaultColor;
  }
}

// Width, colours and flags of a raw cell and its style, as xterm's
// `IBufferCell` reports them; `chars` is left to the caller.
void DecodeCell(GhosttyCell raw, const GhosttyStyle* style, ScreenCell* out) {
  GhosttyCellWide wide = GHOSTTY_CELL_WIDE_NARROW;
  GhosttyCellContentTag tag = GHOSTTY_CELL_CONTENT_CODEPOINT;
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &wide);
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_CONTENT_TAG, &tag);
  out->width = wide == GHOSTTY_CELL_WIDE_WIDE ? 2 : wide == GHOSTTY_CELL_WIDE_SPACER_TAIL ? 0 : 1;
  out->fg = kDefaultColor;
  out->bg = kDefaultColor;
  out->flags = 0;
  if (style != nullptr) {
    out->fg = StyleColor(style->fg_color);
    out->bg = StyleColor(style->bg_color);
    uint32_t flags = 0;
    if (style->bold) flags |= kBold;
    if (style->italic) flags |= kItalic;
    if (style->underline != GHOSTTY_SGR_UNDERLINE_NONE) flags |= kUnderline;
    if (style->inverse) flags |= kInverse;
    if (style->faint) flags |= kDim;
    if (style->invisible) flags |= kConcealed;
    if (style->strikethrough) flags |= kStrikethrough;
    if (style->overline) flags |= kOverline;
    if (style->blink) flags |= kBlink;
    out->flags = flags;
  }
  // A cleared cell keeps the erase colour in its content instead of a style.
  if (tag == GHOSTTY_CELL_CONTENT_BG_COLOR_PALETTE) {
    GhosttyColorPaletteIndex index = 0;
    if (ghostty_cell_get(raw, GHOSTTY_CELL_DATA_COLOR_PALETTE, &index) == GHOSTTY_SUCCESS) {
      out->bg = index;
    }
  } else if (tag == GHOSTTY_CELL_CONTENT_BG_COLOR_RGB) {
    GhosttyColorRgb rgb{};
    if (ghostty_cell_get(raw, GHOSTTY_CELL_DATA_COLOR_RGB, &rgb) == GHOSTTY_SUCCESS) {
      out->bg = kRgbColor | static_cast<int32_t>(ToRgb(rgb));
    }
  }
}

bool HasText(GhosttyCell raw) {
  bool has_text = false;
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_HAS_TEXT, &has_text);
  return has_text;
}

bool HasStyling(GhosttyCell raw) {
  bool styled = false;
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_HAS_STYLING, &styled);
  return styled;
}

GhosttyPoint MakePoint(GhosttyPointTag tag, uint16_t x, uint32_t y) {
  GhosttyPoint point{};
  point.tag = tag;
  point.value.coordinate.x = x;
  point.value.coordinate.y = y;
  return point;
}

// Colour resolution shared by terminal cells and overlay cells.
struct Palette {
  const GhosttyColorRgb* colors;  // 256, the terminal's effective palette
  uint32_t foreground;
  uint32_t background;

  uint32_t Resolve(int32_t value, uint32_t fallback, bool bold) const {
    if (value == kDefaultColor || value < 0) return fallback;
    if ((value & kRgbColor) != 0) return static_cast<uint32_t>(value) & 0xffffff;
    // xterm's default `drawBoldTextInBrightColors`.
    const int index = bold && value < 8 ? value + 8 : value;
    return ToRgb(colors[index & 0xff]);
  }

  // fg/bg/decorations of a cell drawn in `fg`, `bg`, `flags`; `selection`
  // replaces the background of a selected cell.
  void Apply(int32_t fg, int32_t bg, uint32_t flags, const uint32_t* selection,
             FrameCell* out) const {
    uint32_t resolved_fg = Resolve(fg, foreground, (flags & kBold) != 0);
    uint32_t resolved_bg = Resolve(bg, background, false);
    if ((flags & kInverse) != 0) std::swap(resolved_fg, resolved_bg);
    if (selection != nullptr) resolved_bg = *selection;
    // Dimmed by colour, not opacity: the background stays opaque.
    if ((flags & kDim) != 0) resolved_fg = MixHalf(resolved_fg, resolved_bg);
    // Concealed (SGR 8): drawn in the background colour, as xterm does.
    if ((flags & kConcealed) != 0) resolved_fg = resolved_bg;
    out->fg = resolved_fg;
    out->bg = resolved_bg;
    out->decorations = flags & (kBold | kItalic | kUnderline | kStrikethrough | kOverline);
  }
};

}  // namespace

struct TerminalCore::Impl {
  GhosttyTerminal terminal = nullptr;
  GhosttyRenderState render = nullptr;
  GhosttyRenderStateRowIterator row_iterator = nullptr;
  GhosttyRenderStateRowCells row_cells = nullptr;

  // What the terminal answered during the current Feed/Resize.
  std::string replies;
  uint64_t generation = 1;
  uint16_t cols = 0;
  uint16_t rows = 0;
  uint32_t cell_width_px = 0;
  uint32_t cell_height_px = 0;

  std::vector<OverlayCell> overlay;
  std::optional<Caret> caret;
  Theme theme = DefaultTheme();

  Impl() = default;
  Impl(const Impl&) = delete;
  Impl& operator=(const Impl&) = delete;

  ~Impl() {
    ghostty_render_state_row_cells_free(row_cells);
    ghostty_render_state_row_iterator_free(row_iterator);
    ghostty_render_state_free(render);
    ghostty_terminal_free(terminal);
  }

  static void OnWritePty(GhosttyTerminal, void* userdata, const uint8_t* data, size_t len) {
    static_cast<Impl*>(userdata)->replies.append(reinterpret_cast<const char*>(data), len);
  }

  static bool OnDeviceAttributes(GhosttyTerminal, void*, GhosttyDeviceAttributes* out) {
    out->primary.conformance_level = GHOSTTY_DA_CONFORMANCE_VT220;
    out->primary.num_features = 0;
    for (uint16_t feature : kDeviceFeatures) {
      out->primary.features[out->primary.num_features++] = feature;
    }
    out->secondary.device_type = GHOSTTY_DA_DEVICE_TYPE_VT220;
    out->secondary.firmware_version = 0;
    out->secondary.rom_cartridge = 0;
    out->tertiary.unit_id = 0;
    return true;
  }

  // XTWINOPS size queries and in-band size reports (mode 2048).
  static bool OnSize(GhosttyTerminal, void* userdata, GhosttySizeReportSize* out) {
    const Impl* self = static_cast<const Impl*>(userdata);
    out->rows = self->rows;
    out->columns = self->cols;
    out->cell_width = self->cell_width_px;
    out->cell_height = self->cell_height_px;
    return true;
  }

  bool Init(uint16_t initial_cols, uint16_t initial_rows, uint32_t scrollback_lines) {
    if (ghostty_terminal_new(nullptr, &terminal, initial_cols, initial_rows) != GHOSTTY_SUCCESS) {
      return false;
    }
    cols = initial_cols;
    rows = initial_rows;
    const size_t max_lines = scrollback_lines;
    if (ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_LINES, &max_lines) !=
            GHOSTTY_SUCCESS ||
        ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_USERDATA, this) != GHOSTTY_SUCCESS ||
        ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_WRITE_PTY,
                             reinterpret_cast<const void*>(&OnWritePty)) != GHOSTTY_SUCCESS ||
        ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_DEVICE_ATTRIBUTES,
                             reinterpret_cast<const void*>(&OnDeviceAttributes)) !=
            GHOSTTY_SUCCESS ||
        ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_SIZE,
                             reinterpret_cast<const void*>(&OnSize)) != GHOSTTY_SUCCESS) {
      return false;
    }
    ApplyTheme();
    return ghostty_render_state_new(nullptr, &render) == GHOSTTY_SUCCESS &&
           ghostty_render_state_row_iterator_new(nullptr, &row_iterator) == GHOSTTY_SUCCESS &&
           ghostty_render_state_row_cells_new(nullptr, &row_cells) == GHOSTTY_SUCCESS;
  }

  // The theme becomes the terminal's default colours; programs' OSC 4/10/11/12
  // overrides stay on top of it, as in xterm.
  void ApplyTheme() {
    const GhosttyColorRgb foreground = ToGhostty(theme.foreground);
    const GhosttyColorRgb background = ToGhostty(theme.background);
    const GhosttyColorRgb cursor = ToGhostty(theme.cursor);
    GhosttyColorRgb palette[256];
    for (int i = 0; i < 256; ++i) palette[i] = ToGhostty(XtermPalette(theme, i));
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, &foreground);
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, &background);
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, &cursor);
    ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, palette);
  }

  bool ModeOn(GhosttyMode mode) const {
    GhosttyTerminalModeConfig config{mode, false};
    return ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_MODE, &config) ==
               GHOSTTY_SUCCESS &&
           config.value;
  }

  uint32_t ScreenTop() const {
    size_t scrollback = 0;
    ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_SCROLLBACK_ROWS, &scrollback);
    return static_cast<uint32_t>(scrollback);
  }

  // Absolute line at the top of the viewport.
  uint32_t ViewportTop() const {
    GhosttyTerminalScrollbar scrollbar{};
    ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_SCROLLBAR, &scrollbar);
    return static_cast<uint32_t>(scrollbar.offset);
  }

  bool HasSelection() const {
    GhosttySelection selection = GHOSTTY_INIT_SIZED(GhosttySelection);
    return ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_SELECTION, &selection) ==
           GHOSTTY_SUCCESS;
  }

  bool ViewportRef(uint16_t x, uint16_t y, GhosttyGridRef* out) const {
    *out = GHOSTTY_INIT_SIZED(GhosttyGridRef);
    return ghostty_terminal_grid_ref(terminal, MakePoint(GHOSTTY_POINT_TAG_VIEWPORT, x, y), out) ==
           GHOSTTY_SUCCESS;
  }

  bool Install(const GhosttySelection* selection) {
    if (ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_SELECTION, selection) !=
        GHOSTTY_SUCCESS) {
      return false;
    }
    ++generation;
    return true;
  }

  // One cell through a grid reference; false when the reference has no cell.
  static bool ReadCell(const GhosttyGridRef& ref, ScreenCell* out) {
    GhosttyCell raw = 0;
    if (ghostty_grid_ref_cell(&ref, &raw) != GHOSTTY_SUCCESS) return false;
    GhosttyStyle style = GHOSTTY_INIT_SIZED(GhosttyStyle);
    const bool styled =
        HasStyling(raw) && ghostty_grid_ref_style(&ref, &style) == GHOSTTY_SUCCESS;
    DecodeCell(raw, styled ? &style : nullptr, out);
    out->chars.clear();
    if (out->width == 0 || !HasText(raw)) return true;
    std::array<uint32_t, 16> inline_buf{};
    size_t len = 0;
    GhosttyResult result = ghostty_grid_ref_graphemes(&ref, inline_buf.data(), inline_buf.size(), &len);
    if (result == GHOSTTY_SUCCESS) {
      for (size_t i = 0; i < len; ++i) AppendUtf8(out->chars, inline_buf[i]);
    } else if (result == GHOSTTY_OUT_OF_SPACE) {
      std::vector<uint32_t> heap(len);
      if (ghostty_grid_ref_graphemes(&ref, heap.data(), heap.size(), &len) == GHOSTTY_SUCCESS) {
        for (size_t i = 0; i < len; ++i) AppendUtf8(out->chars, heap[i]);
      }
    }
    return true;
  }

  // Visits every viewport cell from the render state: (x, y, raw cell, style
  // or nullptr, UTF-8 text, selected).
  template <typename Visit>
  bool ForEachViewportCell(Visit&& visit) {
    if (ghostty_render_state_update(render, terminal) != GHOSTTY_SUCCESS) return false;
    if (ghostty_render_state_get(render, GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR, &row_iterator) !=
        GHOSTTY_SUCCESS) {
      return false;
    }
    std::string text;
    std::array<uint8_t, 64> inline_buf{};
    while (ghostty_render_state_row_iterator_next(row_iterator)) {
      int32_t y = 0;
      if (ghostty_render_state_row_get(row_iterator, GHOSTTY_RENDER_STATE_ROW_DATA_VIEWPORT_Y,
                                       &y) != GHOSTTY_SUCCESS ||
          y < 0 || y >= rows) {
        continue;
      }
      if (ghostty_render_state_row_get(row_iterator, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS,
                                       &row_cells) != GHOSTTY_SUCCESS) {
        continue;
      }
      GhosttyRenderStateRowSelection selection =
          GHOSTTY_INIT_SIZED(GhosttyRenderStateRowSelection);
      const bool row_selected =
          ghostty_render_state_row_get(row_iterator, GHOSTTY_RENDER_STATE_ROW_DATA_SELECTION,
                                       &selection) == GHOSTTY_SUCCESS;
      uint16_t x = 0;
      while (x < cols && ghostty_render_state_row_cells_next(row_cells)) {
        GhosttyCell raw = 0;
        ghostty_render_state_row_cells_get(row_cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_RAW,
                                           &raw);
        GhosttyStyle style = GHOSTTY_INIT_SIZED(GhosttyStyle);
        const bool styled =
            HasStyling(raw) &&
            ghostty_render_state_row_cells_get(row_cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE,
                                               &style) == GHOSTTY_SUCCESS;
        text.clear();
        if (HasText(raw)) {
          GhosttyBuffer buffer{inline_buf.data(), inline_buf.size(), 0};
          GhosttyResult result = ghostty_render_state_row_cells_get(
              row_cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, &buffer);
          if (result == GHOSTTY_SUCCESS) {
            text.assign(reinterpret_cast<const char*>(buffer.ptr), buffer.len);
          } else if (result == GHOSTTY_OUT_OF_SPACE) {
            text.resize(buffer.len);
            buffer = GhosttyBuffer{reinterpret_cast<uint8_t*>(text.data()), text.size(), 0};
            if (ghostty_render_state_row_cells_get(
                    row_cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, &buffer) !=
                GHOSTTY_SUCCESS) {
              text.clear();
            }
          }
        }
        const bool selected = row_selected && x >= selection.start_x && x <= selection.end_x;
        visit(x, static_cast<uint16_t>(y), raw, styled ? &style : nullptr, text, selected);
        ++x;
      }
    }
    return true;
  }
};

TerminalCore::TerminalCore() : impl_(std::make_unique<Impl>()) {}

TerminalCore::~TerminalCore() = default;

std::unique_ptr<TerminalCore> TerminalCore::Create(uint16_t cols, uint16_t rows,
                                                   uint32_t scrollback_lines) {
  if (cols == 0 || rows == 0) return nullptr;
  std::unique_ptr<TerminalCore> core(new TerminalCore());
  if (!core->impl_->Init(cols, rows, scrollback_lines)) return nullptr;
  return core;
}

std::string TerminalCore::Feed(std::string_view utf8) {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  impl.replies.clear();
  if (utf8.empty()) return {};
  ghostty_terminal_vt_write(impl.terminal, reinterpret_cast<const uint8_t*>(utf8.data()),
                            utf8.size());
  ++impl.generation;
  return std::move(impl.replies);
}

std::string TerminalCore::Resize(uint16_t cols, uint16_t rows, uint32_t cell_width_px,
                                 uint32_t cell_height_px) {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  impl.replies.clear();
  if (cols == 0 || rows == 0) return {};
  impl.cols = cols;
  impl.rows = rows;
  impl.cell_width_px = cell_width_px;
  impl.cell_height_px = cell_height_px;
  if (ghostty_terminal_resize(impl.terminal, cols, rows, cell_width_px, cell_height_px) !=
      GHOSTTY_SUCCESS) {
    // Out of memory: the grid keeps its previous size.
    uint16_t current = 0;
    ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_COLS, &current);
    impl.cols = current;
    ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_ROWS, &current);
    impl.rows = current;
  }
  ++impl.generation;
  return std::move(impl.replies);
}

void TerminalCore::Reset() {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  ghostty_terminal_reset(impl.terminal);
  ghostty_terminal_set(impl.terminal, GHOSTTY_TERMINAL_OPT_SELECTION, nullptr);
  GhosttyTerminalScrollViewport bottom{};
  bottom.tag = GHOSTTY_SCROLL_VIEWPORT_BOTTOM;
  ghostty_terminal_scroll_viewport(impl.terminal, bottom);
  impl.overlay.clear();
  impl.caret.reset();
  impl.replies.clear();
  ++impl.generation;
}

ScreenState TerminalCore::State() {
  std::lock_guard<std::mutex> lock(mutex_);
  const Impl& impl = *impl_;
  ScreenState state;
  uint16_t cursor_y = 0;
  GhosttyTerminalScreen screen = GHOSTTY_TERMINAL_SCREEN_PRIMARY;
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_COLS, &state.cols);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_ROWS, &state.rows);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_CURSOR_X, &state.cursor_x);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &cursor_y);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, &screen);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_CURSOR_VISIBLE, &state.cursor_visible);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING, &state.mouse_tracking);
  state.screen_top = impl.ScreenTop();
  state.cursor_line = state.screen_top + cursor_y;
  state.viewport_top = impl.ViewportTop();
  state.alternate = screen == GHOSTTY_TERMINAL_SCREEN_ALTERNATE;
  state.application_cursor = impl.ModeOn(GHOSTTY_MODE_DECCKM);
  state.bracketed_paste = impl.ModeOn(GHOSTTY_MODE_BRACKETED_PASTE);
  state.generation = impl.generation;
  return state;
}

bool TerminalCore::Cell(uint32_t line, uint16_t col, ScreenCell* out) {
  std::lock_guard<std::mutex> lock(mutex_);
  const Impl& impl = *impl_;
  if (col >= impl.cols) return false;
  GhosttyGridRef ref = GHOSTTY_INIT_SIZED(GhosttyGridRef);
  if (ghostty_terminal_grid_ref(impl.terminal, MakePoint(GHOSTTY_POINT_TAG_SCREEN, col, line),
                                &ref) != GHOSTTY_SUCCESS) {
    return false;
  }
  return Impl::ReadCell(ref, out);
}

std::vector<ScreenCell> TerminalCore::Row(uint32_t line) {
  std::lock_guard<std::mutex> lock(mutex_);
  const Impl& impl = *impl_;
  std::vector<ScreenCell> cells;
  GhosttyGridRef ref = GHOSTTY_INIT_SIZED(GhosttyGridRef);
  if (ghostty_terminal_grid_ref(impl.terminal, MakePoint(GHOSTTY_POINT_TAG_SCREEN, 0, line),
                                &ref) != GHOSTTY_SUCCESS) {
    return cells;
  }
  cells.resize(impl.cols);
  for (uint16_t col = 0; col < impl.cols; ++col) {
    // Resolving the line walks the page list; the row's other cells are the
    // same page row, so each is that reference moved along x.
    ref.x = col;
    if (!Impl::ReadCell(ref, &cells[col])) {
      cells.clear();
      break;
    }
  }
  return cells;
}

void TerminalCore::SetOverlay(std::vector<OverlayCell> cells, std::optional<Caret> caret) {
  std::lock_guard<std::mutex> lock(mutex_);
  impl_->overlay = std::move(cells);
  impl_->caret = caret;
  ++impl_->generation;
}

void TerminalCore::SetTheme(const Theme& theme) {
  std::lock_guard<std::mutex> lock(mutex_);
  impl_->theme = theme;
  impl_->ApplyTheme();
  ++impl_->generation;
}

void TerminalCore::ScrollViewport(int32_t delta_rows) {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  const uint32_t before = impl.ViewportTop();
  GhosttyTerminalScrollViewport scroll{};
  scroll.tag = GHOSTTY_SCROLL_VIEWPORT_DELTA;
  scroll.value.delta = delta_rows;
  ghostty_terminal_scroll_viewport(impl.terminal, scroll);
  if (impl.ViewportTop() != before) ++impl.generation;
}

void TerminalCore::ScrollToBottom() {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  const uint32_t before = impl.ViewportTop();
  GhosttyTerminalScrollViewport scroll{};
  scroll.tag = GHOSTTY_SCROLL_VIEWPORT_BOTTOM;
  ghostty_terminal_scroll_viewport(impl.terminal, scroll);
  if (impl.ViewportTop() != before) ++impl.generation;
}

bool TerminalCore::SelectWordAt(uint16_t x, uint16_t y) {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  GhosttyTerminalSelectWordOptions options = GHOSTTY_INIT_SIZED(GhosttyTerminalSelectWordOptions);
  if (!impl.ViewportRef(x, y, &options.ref)) return false;
  GhosttySelection selection = GHOSTTY_INIT_SIZED(GhosttySelection);
  if (ghostty_terminal_select_word(impl.terminal, &options, &selection) != GHOSTTY_SUCCESS) {
    return false;
  }
  return impl.Install(&selection);
}

void TerminalCore::SelectRange(uint16_t anchor_x, uint16_t anchor_y, uint16_t x, uint16_t y) {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  GhosttySelection selection = GHOSTTY_INIT_SIZED(GhosttySelection);
  if (!impl.ViewportRef(anchor_x, anchor_y, &selection.start) ||
      !impl.ViewportRef(x, y, &selection.end)) {
    return;
  }
  selection.rectangle = false;
  impl.Install(&selection);
}

bool TerminalCore::SelectAll() {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  GhosttySelection selection = GHOSTTY_INIT_SIZED(GhosttySelection);
  if (ghostty_terminal_select_all(impl.terminal, &selection) != GHOSTTY_SUCCESS) return false;
  return impl.Install(&selection);
}

void TerminalCore::ClearSelection() {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  if (!impl.HasSelection()) return;
  impl.Install(nullptr);
}

bool TerminalCore::HasSelection() {
  std::lock_guard<std::mutex> lock(mutex_);
  return impl_->HasSelection();
}

std::optional<std::string> TerminalCore::SelectionText() {
  std::lock_guard<std::mutex> lock(mutex_);
  GhosttyTerminalSelectionFormatOptions options =
      GHOSTTY_INIT_SIZED(GhosttyTerminalSelectionFormatOptions);
  options.emit = GHOSTTY_FORMATTER_FORMAT_PLAIN;
  options.unwrap = true;
  options.trim = true;
  options.selection = nullptr;
  uint8_t* ptr = nullptr;
  size_t len = 0;
  if (ghostty_terminal_selection_format_alloc(impl_->terminal, nullptr, options, &ptr, &len) !=
      GHOSTTY_SUCCESS) {
    return std::nullopt;
  }
  std::string text(reinterpret_cast<const char*>(ptr), len);
  ghostty_free(nullptr, ptr, len);
  return text;
}

std::optional<std::string> TerminalCore::HyperlinkAt(uint16_t x, uint16_t y) {
  std::lock_guard<std::mutex> lock(mutex_);
  GhosttyGridRef ref;
  if (!impl_->ViewportRef(x, y, &ref)) return std::nullopt;
  size_t len = 0;
  GhosttyResult result = ghostty_grid_ref_hyperlink_uri(&ref, nullptr, 0, &len);
  if (result == GHOSTTY_SUCCESS || len == 0) return std::nullopt;
  if (result != GHOSTTY_OUT_OF_SPACE) return std::nullopt;
  std::string uri(len, '\0');
  if (ghostty_grid_ref_hyperlink_uri(&ref, reinterpret_cast<uint8_t*>(uri.data()), uri.size(),
                                     &len) != GHOSTTY_SUCCESS) {
    return std::nullopt;
  }
  uri.resize(len);
  return uri;
}

std::string TerminalCore::VisibleText() {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  std::vector<std::string> lines(impl.rows);
  impl.ForEachViewportCell([&](uint16_t, uint16_t y, GhosttyCell raw, const GhosttyStyle*,
                               const std::string& text, bool) {
    GhosttyCellWide wide = GHOSTTY_CELL_WIDE_NARROW;
    ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &wide);
    if (wide == GHOSTTY_CELL_WIDE_SPACER_TAIL) return;
    lines[y] += text.empty() ? std::string(" ") : text;
  });
  std::string out;
  for (size_t y = 0; y < lines.size(); ++y) {
    std::string& line = lines[y];
    const size_t end = line.find_last_not_of(' ');
    line.resize(end == std::string::npos ? 0 : end + 1);
    if (y > 0) out.push_back('\n');
    out += line;
  }
  return out;
}

Frame TerminalCore::Snapshot() {
  std::lock_guard<std::mutex> lock(mutex_);
  Impl& impl = *impl_;
  Frame frame;
  frame.generation = impl.generation;
  frame.cols = impl.cols;
  frame.rows = impl.rows;
  frame.cells.resize(size_t{impl.cols} * impl.rows);
  const uint32_t viewport_top = impl.ViewportTop();

  // The terminal's effective colours (the theme under any OSC overrides).
  GhosttyColorRgb palette[256];
  GhosttyColorRgb foreground = ToGhostty(impl.theme.foreground);
  GhosttyColorRgb background = ToGhostty(impl.theme.background);
  GhosttyColorRgb cursor_color = ToGhostty(impl.theme.cursor);
  for (int i = 0; i < 256; ++i) palette[i] = ToGhostty(XtermPalette(impl.theme, i));
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE, palette);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND, &foreground);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND, &background);
  ghostty_terminal_get(impl.terminal, GHOSTTY_TERMINAL_DATA_COLOR_CURSOR, &cursor_color);
  const Palette resolver{palette, ToRgb(foreground), ToRgb(background)};
  frame.background = resolver.background;
  frame.cursor_color = ToRgb(cursor_color);
  const uint32_t selection_color = impl.theme.selection & 0xffffff;

  const bool captured = impl.ForEachViewportCell(
      [&](uint16_t x, uint16_t y, GhosttyCell raw, const GhosttyStyle* style,
          const std::string& text, bool selected) {
        ScreenCell cell;
        DecodeCell(raw, style, &cell);
        FrameCell& out = frame.cells[size_t{y} * frame.cols + x];
        out.text = cell.width == 0 ? std::string() : text;
        out.width = cell.width;
        resolver.Apply(cell.fg, cell.bg, cell.flags, selected ? &selection_color : nullptr, &out);
      });
  if (!captured) {
    for (FrameCell& cell : frame.cells) {
      cell.fg = resolver.foreground;
      cell.bg = resolver.background;
    }
    return frame;
  }

  // The overlay, opaque over the cells it predicts, in their `like` style.
  auto viewport_cell = [&](uint32_t line, uint16_t col) -> FrameCell* {
    if (line < viewport_top || col >= frame.cols) return nullptr;
    const uint32_t y = line - viewport_top;
    if (y >= frame.rows) return nullptr;
    return &frame.cells[size_t{y} * frame.cols + col];
  };
  const OverlayCell* caret_cell = nullptr;
  for (const OverlayCell& predicted : impl.overlay) {
    if (impl.caret && predicted.line == impl.caret->line && predicted.col == impl.caret->col) {
      caret_cell = &predicted;
    }
    FrameCell* out = viewport_cell(predicted.line, predicted.col);
    if (out == nullptr) continue;
    out->text = predicted.chars.value_or(std::string());
    out->width = 1;
    resolver.Apply(predicted.fg, predicted.bg, predicted.flags, nullptr, out);
    if (predicted.overdue) out->decorations |= kUnderline;
  }
  // The caret: the cell drawn in cursorAccent on cursor, showing the predicted
  // character under it if there is one (blank otherwise), as the painter does.
  if (impl.caret) {
    FrameCell* out = viewport_cell(impl.caret->line, impl.caret->col);
    if (out != nullptr) {
      out->text = caret_cell != nullptr ? caret_cell->chars.value_or(std::string()) : std::string();
      out->width = 1;
      const uint32_t flags = caret_cell != nullptr ? caret_cell->flags : 0;
      out->decorations = flags & (kBold | kItalic | kUnderline | kStrikethrough | kOverline);
      if (caret_cell != nullptr && caret_cell->overdue) out->decorations |= kUnderline;
      out->fg = impl.theme.cursor_accent & 0xffffff;
      out->bg = impl.theme.cursor & 0xffffff;
    }
  }

  // The real cursor, unless hidden, out of view, or covered by the overlay.
  GhosttyRenderStateCursor cursor = GHOSTTY_INIT_SIZED(GhosttyRenderStateCursor);
  if (ghostty_render_state_get(impl.render, GHOSTTY_RENDER_STATE_DATA_CURSOR, &cursor) ==
          GHOSTTY_SUCCESS &&
      cursor.visible && cursor.viewport_has_value) {
    uint16_t x = cursor.viewport_x;
    const uint16_t y = cursor.viewport_y;
    if (cursor.wide_tail && x > 0) --x;
    const uint32_t line = viewport_top + y;
    bool covered = impl.caret && impl.caret->line == line && impl.caret->col == x;
    for (const OverlayCell& predicted : impl.overlay) {
      covered = covered || (predicted.line == line && predicted.col == x);
    }
    switch (cursor.visual_style) {
      case GHOSTTY_RENDER_STATE_CURSOR_VISUAL_STYLE_BAR:
        frame.cursor_shape = CursorShape::kBar;
        break;
      case GHOSTTY_RENDER_STATE_CURSOR_VISUAL_STYLE_UNDERLINE:
        frame.cursor_shape = CursorShape::kUnderline;
        break;
      case GHOSTTY_RENDER_STATE_CURSOR_VISUAL_STYLE_BLOCK_HOLLOW:
        frame.cursor_shape = CursorShape::kHollowBlock;
        break;
      default:
        frame.cursor_shape = CursorShape::kBlock;
        break;
    }
    if (!covered && x < frame.cols && y < frame.rows) {
      frame.cursor = std::make_pair(x, y);
      // A block cursor shows the glyph under it in cursorAccent, as xterm
      // does: resolved here so renderers draw the cell and no block.
      if (frame.cursor_shape == CursorShape::kBlock) {
        FrameCell& under = frame.cells[size_t{y} * frame.cols + x];
        const uint16_t span = under.width == 2 && x + 1 < frame.cols ? 2 : 1;
        for (uint16_t i = 0; i < span; ++i) {
          FrameCell& cell = frame.cells[size_t{y} * frame.cols + x + i];
          cell.fg = impl.theme.cursor_accent & 0xffffff;
          cell.bg = frame.cursor_color;
        }
      }
    }
  }
  ghostty_render_state_clean(impl.render);
  return frame;
}

}  // namespace noli::terminal
