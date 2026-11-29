// Objective-C face of the shared C++ core (cpp/TerminalCore.h) for Swift:
// Swift cannot call the C++ class, so this wraps one TerminalCore and
// converts at the boundary. Every method is as thread-safe as the core.
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// `ScreenState` (absolute xterm lines).
typedef struct {
  uint16_t cols;
  uint16_t rows;
  uint16_t cursorX;
  uint32_t cursorLine;
  uint32_t screenTop;
  uint32_t viewportTop;
  BOOL alternate;
  BOOL cursorVisible;
  BOOL applicationCursor;
  BOOL bracketedPaste;
  BOOL mouseTracking;
  uint64_t generation;
} NoliTerminalState;

/// `CursorShape`.
typedef NS_ENUM(uint8_t, NoliTerminalCursorShape) {
  NoliTerminalCursorShapeBlock = 0,
  NoliTerminalCursorShapeBar = 1,
  NoliTerminalCursorShapeUnderline = 2,
  NoliTerminalCursorShapeHollowBlock = 3,
};

/// `ScreenCell.flags` / `FrameCell.decorations` bits.
typedef NS_OPTIONS(uint32_t, NoliTerminalCellFlags) {
  NoliTerminalCellFlagsBold = 1,
  NoliTerminalCellFlagsItalic = 2,
  NoliTerminalCellFlagsUnderline = 4,
  NoliTerminalCellFlagsInverse = 8,
  NoliTerminalCellFlagsDim = 16,
  NoliTerminalCellFlagsConcealed = 32,
  NoliTerminalCellFlagsStrikethrough = 64,
  NoliTerminalCellFlagsOverline = 128,
  NoliTerminalCellFlagsBlink = 256,
};

/// `scalars[i]` for a cell whose text is more than one Unicode scalar
/// (a grapheme cluster): read it with `-textAtIndex:`.
extern const uint32_t NoliTerminalComplexText;

/// One `Frame`, flattened into parallel arrays of `rows * cols` cells
/// (row-major, top viewport row first) a renderer walks without allocating.
@interface NoliTerminalFrame : NSObject
@property(nonatomic, readonly) NSInteger cols;
@property(nonatomic, readonly) NSInteger rows;
/// The real cursor in viewport cells; -1 when absent (hidden, scrolled out
/// of view or masked by the overlay).
@property(nonatomic, readonly) NSInteger cursorX;
@property(nonatomic, readonly) NSInteger cursorY;
@property(nonatomic, readonly) NoliTerminalCursorShape cursorShape;
@property(nonatomic, readonly) uint32_t cursorColor;
@property(nonatomic, readonly) uint32_t background;
@property(nonatomic, readonly) uint64_t generation;
/// Per cell: 0 for an empty cell or spacer, the scalar for single-scalar
/// text, `NoliTerminalComplexText` otherwise.
@property(nonatomic, readonly) const uint32_t *scalars NS_RETURNS_INNER_POINTER;
/// Final 0xRRGGBB colours.
@property(nonatomic, readonly) const uint32_t *foregrounds NS_RETURNS_INNER_POINTER;
@property(nonatomic, readonly) const uint32_t *backgrounds NS_RETURNS_INNER_POINTER;
/// Bold, italic, underline, strikethrough, overline bits.
@property(nonatomic, readonly) const uint32_t *decorations NS_RETURNS_INNER_POINTER;
/// 1, 2 for a wide character's first cell, 0 for its spacer.
@property(nonatomic, readonly) const uint8_t *widths NS_RETURNS_INNER_POINTER;
- (NSString *)textAtIndex:(NSInteger)index;
- (instancetype)init NS_UNAVAILABLE;
@end

/// One `ScreenCell` row, as `NoliTerminal.row` returns it to JavaScript.
@interface NoliTerminalRow : NSObject
@property(nonatomic, readonly) NSArray<NSString *> *chars;
/// `[width, fg, bg, flags]` per cell.
@property(nonatomic, readonly) NSArray<NSNumber *> *meta;
- (instancetype)init NS_UNAVAILABLE;
@end

@interface NoliTerminalCore : NSObject
/// nil when libghostty-vt refuses (out of memory).
- (nullable instancetype)initWithCols:(uint16_t)cols
                                 rows:(uint16_t)rows
                      scrollbackLines:(uint32_t)scrollbackLines NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/// Parses output; returns the terminal's answers to queries in it.
- (NSString *)feed:(NSString *)utf8;
/// Feeds raw UTF-8 bytes (tests and benchmarks), without an NSString.
- (NSString *)feedBytes:(const char *)bytes length:(NSUInteger)length;
- (NSString *)resizeCols:(uint16_t)cols
                    rows:(uint16_t)rows
              cellWidthPx:(uint32_t)cellWidthPx
             cellHeightPx:(uint32_t)cellHeightPx;
- (void)reset;
- (NoliTerminalState)state;
/// nil outside the buffer.
- (nullable NoliTerminalRow *)rowAtLine:(uint32_t)line;

/// `cells` is `[line, col, fg, bg, flags, overdue]` per overlay cell and
/// `chars` its text (NSNull: unknown); a negative caret line means no caret.
- (void)setOverlayCells:(NSArray<NSNumber *> *)cells
                  chars:(NSArray *)chars
              caretLine:(NSInteger)caretLine
               caretCol:(NSInteger)caretCol;
/// `[foreground, background, cursor, cursorAccent, selection, ansi0...ansi15]`;
/// missing ANSI entries keep the core's defaults.
- (void)setThemeColors:(NSArray<NSNumber *> *)colors;

- (void)scrollViewport:(int32_t)deltaRows;
- (void)scrollToBottom;

- (BOOL)selectWordAtX:(uint16_t)x y:(uint16_t)y;
- (void)selectFromAnchorX:(uint16_t)anchorX anchorY:(uint16_t)anchorY toX:(uint16_t)x y:(uint16_t)y;
- (BOOL)selectAll;
- (void)clearSelection;
- (BOOL)hasSelection;
- (nullable NSString *)selectionText;
- (nullable NSString *)hyperlinkAtX:(uint16_t)x y:(uint16_t)y;
- (NSString *)visibleText;

- (NoliTerminalFrame *)snapshot;
@end

NS_ASSUME_NONNULL_END
