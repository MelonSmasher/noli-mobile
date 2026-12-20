package expo.modules.nolireviewdiff

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** File headers take the chrome face JavaScript names, and the UI face when an older bundle names none. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], manifest = Config.NONE)
class ReviewDiffChromeFontTest {
  private val ui = """"uiFontFamily":"Inter-Regular","uiBoldFontFamily":"Inter-SemiBold""""

  @Test
  fun chromeFacesComeFromTheStyle() {
    val style = DiffStyle.fromJson(
      """{$ui,"chromeFontFamily":"JetBrainsMono-Regular","chromeBoldFontFamily":"JetBrainsMono-Bold","chromeMediumFontFamily":"JetBrainsMono-Medium"}""",
      DiffStyle.defaults(1f),
      1f,
    )
    assertEquals("JetBrainsMono-Regular", style.chromeFontFamily)
    assertEquals("JetBrainsMono-Bold", style.chromeBoldFontFamily)
    assertEquals("JetBrainsMono-Medium", style.chromeMediumFontFamily)
    assertEquals("Inter-Regular", style.uiFontFamily)
  }

  @Test
  fun aBundleNamingNoMediumFaceDrawsItsMediumInTheChromeRegular() {
    val style = DiffStyle.fromJson(
      """{$ui,"chromeFontFamily":"JetBrainsMono-Regular","chromeBoldFontFamily":"JetBrainsMono-Bold"}""",
      DiffStyle.defaults(1f),
      1f,
    )
    assertEquals("JetBrainsMono-Regular", style.chromeMediumFontFamily)
  }

  @Test
  fun chromeWeightsDrawTheFacesIosDraws() {
    // JetBrains Mono ships no semibold: iOS asks for bold above medium, and so does Android now.
    assertEquals(ChromeFace.MEDIUM, chromeFaceForWeight("medium"))
    for (weight in listOf("semibold", "semi-bold", "bold", "heavy", "black")) {
      assertEquals(weight, ChromeFace.BOLD, chromeFaceForWeight(weight))
    }
    for (weight in listOf("regular", "normal", "light")) {
      assertEquals(weight, ChromeFace.REGULAR, chromeFaceForWeight(weight))
    }
  }

  @Test
  fun withoutChromeFacesTheHeadersKeepTheUiFaces() {
    val previous = DiffStyle.fromJson(
      """{$ui,"chromeFontFamily":"JetBrainsMono-Regular","chromeBoldFontFamily":"JetBrainsMono-Bold"}""",
      DiffStyle.defaults(1f),
      1f,
    )
    for (fallback in listOf(DiffStyle.defaults(1f), previous)) {
      val style = DiffStyle.fromJson("{$ui}", fallback, 1f)
      assertEquals("Inter-Regular", style.chromeFontFamily)
      assertEquals("Inter-SemiBold", style.chromeBoldFontFamily)
    }
  }

  @Test
  fun theDefaultsDrawHeadersInTheUiFaces() {
    val style = DiffStyle.defaults(1f)
    assertEquals(style.uiFontFamily, style.chromeFontFamily)
    assertEquals(style.uiBoldFontFamily, style.chromeBoldFontFamily)
  }
}
