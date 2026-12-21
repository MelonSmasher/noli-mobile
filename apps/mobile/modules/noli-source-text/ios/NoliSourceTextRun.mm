#import "NoliSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "NoliSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/NoliSourceTextSpec/Props.h>
#import <react/renderer/components/NoliSourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface NoliSourceTextRun () <RCTNoliSourceTextRunViewProtocol>

@end

@implementation NoliSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      NoliSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const NoliSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<NoliSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<NoliSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> NoliSourceTextRunCls(void) {
  return NoliSourceTextRun.class;
}

@end
