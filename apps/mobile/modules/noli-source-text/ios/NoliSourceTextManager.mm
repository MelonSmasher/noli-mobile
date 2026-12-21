#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface NoliSourceTextManager : RCTViewManager
@end

@implementation NoliSourceTextManager

RCT_EXPORT_MODULE(NoliSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface NoliSourceTextRunManager : RCTViewManager
@end

@implementation NoliSourceTextRunManager

RCT_EXPORT_MODULE(NoliSourceTextRun)

- (UIView *)view {
  return nil;
}

@end
