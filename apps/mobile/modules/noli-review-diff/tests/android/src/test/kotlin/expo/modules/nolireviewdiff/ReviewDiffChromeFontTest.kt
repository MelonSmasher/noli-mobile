package expo.modules.nolireviewdiff

import android.graphics.Paint
import android.graphics.Typeface
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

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
    for (weight in listOf("regular", "light")) {
      assertEquals(weight, ChromeFace.REGULAR, chromeFaceForWeight(weight))
    }
  }

  /** The face each weight's paint actually gets, and a new medium family replacing a cached one. */
  @Test
  @GraphicsMode(GraphicsMode.Mode.LEGACY)
  fun chromePaintTakesTheFaceForItsWeight() {
    val drawing = ReviewDiffCanvasDrawing(RuntimeEnvironment.getApplication())
    fun style(medium: String) = DiffStyle.fromJson(
      """{$ui,"chromeFontFamily":"Chrome-Regular","chromeBoldFontFamily":"Chrome-Bold","chromeMediumFontFamily":"$medium"}""",
      DiffStyle.defaults(1f),
      1f,
    )
    fun face(weight: String): Pair<String, Int> {
      val paint = Paint()
      drawing.configureChromePaint(paint, 0, 10f, weight)
      val description = shadowOf(paint.typeface).fontDescription
      return description.familyName to description.style
    }
    fun family(weight: String) = face(weight).first
    drawing.applyFonts(style("Chrome-Medium"))
    // Asked for as a normal style: asking a 500-only family for bold would fake-bold the medium.
    assertEquals("Chrome-Medium" to Typeface.NORMAL, face("medium"))
    assertEquals("Chrome-Bold", family("semibold"))
    assertEquals("Chrome-Regular", family("regular"))
    drawing.applyFonts(style("Chrome-Medium-2"))
    assertEquals("Chrome-Medium-2", family("medium"))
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
      assertEquals("Inter-Regular", style.chromeMediumFontFamily)
    }
  }

  @Test
  fun theDefaultsDrawHeadersInTheUiFaces() {
    val style = DiffStyle.defaults(1f)
    assertEquals(style.uiFontFamily, style.chromeFontFamily)
    assertEquals(style.uiBoldFontFamily, style.chromeBoldFontFamily)
    assertEquals(style.uiFontFamily, style.chromeMediumFontFamily)
  }
}
