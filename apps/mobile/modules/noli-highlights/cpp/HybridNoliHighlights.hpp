#pragma once

#include "HybridNoliHighlightsSpec.hpp"

namespace margelo::nitro::nolihighlights {

class HybridNoliHighlights : public HybridNoliHighlightsSpec {
public:
  HybridNoliHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::nolihighlights
