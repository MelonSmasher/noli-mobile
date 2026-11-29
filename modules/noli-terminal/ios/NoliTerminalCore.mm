#import "NoliTerminalCore.h"

#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "../cpp/TerminalCore.h"

using noli::terminal::Caret;
using noli::terminal::Frame;
using noli::terminal::OverlayCell;
using noli::terminal::ScreenCell;
using noli::terminal::ScreenState;
using noli::terminal::TerminalCore;
using noli::terminal::Theme;

const uint32_t NoliTerminalComplexText = 0xFFFFFFFF;

namespace {

// UTF-8 straight into a std::string: no autoreleased buffer on the
// JavaScript thread, which drains its pool rarely.
std::string ToUtf8(NSString *string) {
  NSUInteger capacity = [string maximumLengthOfBytesUsingEncoding:NSUTF8StringEncoding];
  std::string out(capacity, '\0');
  NSUInteger used = 0;
  [string getBytes:out.data()
           maxLength:capacity
          usedLength:&used
            encoding:NSUTF8StringEncoding
             options:NSStringEncodingConversionAllowLossy
               range:NSMakeRange(0, string.length)
      remainingRange:NULL];
  out.resize(used);
  return out;
}

NSString *FromUtf8(const char *bytes, size_t length) {
  if (length == 0) return @"";
  NSString *string = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
  if (string != nil) return string;
  // Malformed UTF-8 decodes with U+FFFD replacements rather than vanishing.
  NSString *converted = nil;
  [NSString stringEncodingForData:[NSData dataWithBytes:bytes length:length]
                  encodingOptions:@{
                    NSStringEncodingDetectionSuggestedEncodingsKey : @[ @(NSUTF8StringEncoding) ],
                    NSStringEncodingDetectionUseOnlySuggestedEncodingsKey : @YES,
                    NSStringEncodingDetectionAllowLossyKey : @YES,
                  }
                  convertedString:&converted
              usedLossyConversion:NULL];
  return converted ?: @"";
}

NSString *FromUtf8(const std::string &string) { return FromUtf8(string.data(), string.size()); }

// The scalar a single-scalar cell holds, 0 for an empty one, or
// NoliTerminalComplexText for a cluster (or bytes that do not decode).
uint32_t SoleScalar(const std::string &text) {
  if (text.empty()) return 0;
  const auto *bytes = reinterpret_cast<const unsigned char *>(text.data());
  size_t length = 0;
  uint32_t scalar = 0;
  if (bytes[0] < 0x80) {
    length = 1;
    scalar = bytes[0];
  } else if ((bytes[0] & 0xE0) == 0xC0) {
    length = 2;
    scalar = bytes[0] & 0x1F;
  } else if ((bytes[0] & 0xF0) == 0xE0) {
    length = 3;
    scalar = bytes[0] & 0x0F;
  } else if ((bytes[0] & 0xF8) == 0xF0) {
    length = 4;
    scalar = bytes[0] & 0x07;
  } else {
    return NoliTerminalComplexText;
  }
  if (text.size() != length) return NoliTerminalComplexText;
  for (size_t i = 1; i < length; ++i) {
    if ((bytes[i] & 0xC0) != 0x80) return NoliTerminalComplexText;
    scalar = (scalar << 6) | (bytes[i] & 0x3F);
  }
  return scalar;
}

// xterm's default ANSI colours, for a theme that lists fewer than 16.
constexpr uint32_t kXtermAnsi[16] = {
    0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5,
    0x7f7f7f, 0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff,
};

}  // namespace

@implementation NoliTerminalFrame {
  Frame _frame;
  std::vector<uint32_t> _scalars;
  std::vector<uint32_t> _foregrounds;
  std::vector<uint32_t> _backgrounds;
  std::vector<uint32_t> _decorations;
  std::vector<uint8_t> _widths;
}

- (instancetype)initWithFrame:(Frame &&)frame {
  if ((self = [super init])) {
    _frame = std::move(frame);
    size_t count = _frame.cells.size();
    _scalars.resize(count);
    _foregrounds.resize(count);
    _backgrounds.resize(count);
    _decorations.resize(count);
    _widths.resize(count);
    for (size_t i = 0; i < count; ++i) {
      const auto &cell = _frame.cells[i];
      _scalars[i] = cell.width == 0 ? 0 : SoleScalar(cell.text);
      _foregrounds[i] = cell.fg;
      _backgrounds[i] = cell.bg;
      _decorations[i] = cell.decorations;
      _widths[i] = cell.width;
    }
  }
  return self;
}

- (NSInteger)cols {
  return _frame.cols;
}

- (NSInteger)rows {
  return _frame.rows;
}

- (NSInteger)cursorX {
  return _frame.cursor ? _frame.cursor->first : -1;
}

- (NSInteger)cursorY {
  return _frame.cursor ? _frame.cursor->second : -1;
}

- (NoliTerminalCursorShape)cursorShape {
  return static_cast<NoliTerminalCursorShape>(_frame.cursor_shape);
}

- (uint32_t)cursorColor {
  return _frame.cursor_color;
}

- (uint32_t)background {
  return _frame.background;
}

- (uint64_t)generation {
  return _frame.generation;
}

- (const uint32_t *)scalars {
  return _scalars.data();
}

- (const uint32_t *)foregrounds {
  return _foregrounds.data();
}

- (const uint32_t *)backgrounds {
  return _backgrounds.data();
}

- (const uint32_t *)decorations {
  return _decorations.data();
}

- (const uint8_t *)widths {
  return _widths.data();
}

- (NSString *)textAtIndex:(NSInteger)index {
  if (index < 0 || static_cast<size_t>(index) >= _frame.cells.size()) return @"";
  return FromUtf8(_frame.cells[static_cast<size_t>(index)].text);
}

@end

@implementation NoliTerminalRow

- (instancetype)initWithCells:(const std::vector<ScreenCell> &)cells {
  if ((self = [super init])) {
    NSMutableArray<NSString *> *chars = [NSMutableArray arrayWithCapacity:cells.size()];
    NSMutableArray<NSNumber *> *meta = [NSMutableArray arrayWithCapacity:cells.size() * 4];
    for (const auto &cell : cells) {
      [chars addObject:FromUtf8(cell.chars)];
      [meta addObject:@(cell.width)];
      [meta addObject:@(cell.fg)];
      [meta addObject:@(cell.bg)];
      [meta addObject:@(cell.flags)];
    }
    _chars = chars;
    _meta = meta;
  }
  return self;
}

@end

@implementation NoliTerminalCore {
  std::unique_ptr<TerminalCore> _core;
}

- (nullable instancetype)initWithCols:(uint16_t)cols rows:(uint16_t)rows scrollbackLines:(uint32_t)scrollbackLines {
  auto core = TerminalCore::Create(cols, rows, scrollbackLines);
  if (!core) return nil;
  if ((self = [super init])) {
    _core = std::move(core);
  }
  return self;
}

- (NSString *)feed:(NSString *)utf8 {
  return FromUtf8(_core->Feed(ToUtf8(utf8)));
}

- (NSString *)feedBytes:(const char *)bytes length:(NSUInteger)length {
  return FromUtf8(_core->Feed(std::string_view(bytes, length)));
}

- (NSString *)resizeCols:(uint16_t)cols
                    rows:(uint16_t)rows
              cellWidthPx:(uint32_t)cellWidthPx
             cellHeightPx:(uint32_t)cellHeightPx {
  return FromUtf8(_core->Resize(cols, rows, cellWidthPx, cellHeightPx));
}

- (void)reset {
  _core->Reset();
}

- (NoliTerminalState)state {
  ScreenState state = _core->State();
  NoliTerminalState out;
  out.cols = state.cols;
  out.rows = state.rows;
  out.cursorX = state.cursor_x;
  out.cursorLine = state.cursor_line;
  out.screenTop = state.screen_top;
  out.viewportTop = state.viewport_top;
  out.alternate = state.alternate;
  out.cursorVisible = state.cursor_visible;
  out.applicationCursor = state.application_cursor;
  out.bracketedPaste = state.bracketed_paste;
  out.mouseTracking = state.mouse_tracking;
  out.generation = state.generation;
  return out;
}

- (nullable NoliTerminalRow *)rowAtLine:(uint32_t)line {
  std::vector<ScreenCell> cells = _core->Row(line);
  if (cells.empty()) return nil;
  return [[NoliTerminalRow alloc] initWithCells:cells];
}

- (void)setOverlayCells:(NSArray<NSNumber *> *)cells
                  chars:(NSArray *)chars
              caretLine:(NSInteger)caretLine
               caretCol:(NSInteger)caretCol {
  NSUInteger count = MIN(cells.count / 6, chars.count);
  std::vector<OverlayCell> overlay;
  overlay.reserve(count);
  for (NSUInteger i = 0; i < count; ++i) {
    OverlayCell cell;
    cell.line = cells[i * 6].unsignedIntValue;
    cell.col = cells[i * 6 + 1].unsignedShortValue;
    cell.fg = cells[i * 6 + 2].intValue;
    cell.bg = cells[i * 6 + 3].intValue;
    cell.flags = cells[i * 6 + 4].unsignedIntValue;
    cell.overdue = cells[i * 6 + 5].intValue != 0;
    id text = chars[i];
    if ([text isKindOfClass:[NSString class]]) cell.chars = ToUtf8(text);
    overlay.push_back(std::move(cell));
  }
  std::optional<Caret> caret;
  if (caretLine >= 0 && caretCol >= 0) {
    caret = Caret{static_cast<uint32_t>(caretLine), static_cast<uint16_t>(caretCol)};
  }
  _core->SetOverlay(std::move(overlay), caret);
}

- (void)setThemeColors:(NSArray<NSNumber *> *)colors {
  Theme theme;
  auto color = [&](NSUInteger index, uint32_t fallback) -> uint32_t {
    return index < colors.count ? (colors[index].unsignedIntValue & 0xFFFFFF) : fallback;
  };
  theme.foreground = color(0, theme.foreground);
  theme.background = color(1, theme.background);
  theme.cursor = color(2, theme.cursor);
  theme.cursor_accent = color(3, theme.cursor_accent);
  theme.selection = color(4, theme.selection);
  for (NSUInteger i = 0; i < 16; ++i) theme.ansi[i] = color(5 + i, kXtermAnsi[i]);
  _core->SetTheme(theme);
}

- (void)scrollViewport:(int32_t)deltaRows {
  _core->ScrollViewport(deltaRows);
}

- (void)scrollToBottom {
  _core->ScrollToBottom();
}

- (BOOL)selectWordAtX:(uint16_t)x y:(uint16_t)y {
  return _core->SelectWordAt(x, y);
}

- (void)selectFromAnchorX:(uint16_t)anchorX anchorY:(uint16_t)anchorY toX:(uint16_t)x y:(uint16_t)y {
  _core->SelectRange(anchorX, anchorY, x, y);
}

- (BOOL)selectAll {
  return _core->SelectAll();
}

- (void)clearSelection {
  _core->ClearSelection();
}

- (BOOL)hasSelection {
  return _core->HasSelection();
}

- (nullable NSString *)selectionText {
  auto text = _core->SelectionText();
  return text ? FromUtf8(*text) : nil;
}

- (nullable NSString *)hyperlinkAtX:(uint16_t)x y:(uint16_t)y {
  auto uri = _core->HyperlinkAt(x, y);
  return uri ? FromUtf8(*uri) : nil;
}

- (NSString *)visibleText {
  return FromUtf8(_core->VisibleText());
}

- (NoliTerminalFrame *)snapshot {
  return [[NoliTerminalFrame alloc] initWithFrame:_core->Snapshot()];
}

@end
