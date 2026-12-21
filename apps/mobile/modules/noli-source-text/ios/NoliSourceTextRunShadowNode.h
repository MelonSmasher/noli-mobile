#pragma once

#include <react/renderer/components/NoliSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/NoliSourceTextSpec/Props.h>
#include <react/renderer/components/NoliSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char NoliSourceTextRunComponentName[];

using NoliSourceTextRunShadowNode =
    ConcreteViewShadowNode<NoliSourceTextRunComponentName, NoliSourceTextRunProps,
                           NoliSourceTextRunEventEmitter, NoliSourceTextRunState>;
} // namespace facebook::react
