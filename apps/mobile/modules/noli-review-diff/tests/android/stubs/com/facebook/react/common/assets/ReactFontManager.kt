package com.facebook.react.common.assets

import android.content.res.AssetManager
import android.graphics.Typeface

/** React Native's font lookup, reduced to the system's: this harness bundles no font assets. */
class ReactFontManager private constructor() {
  fun getTypeface(fontFamilyName: String, style: Int, assetManager: AssetManager?): Typeface =
    Typeface.create(fontFamilyName, style)

  companion object {
    private val instance = ReactFontManager()

    @JvmStatic fun getInstance(): ReactFontManager = instance
  }
}
