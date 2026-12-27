package com.brasa.tv.feature.home

import android.app.Application
import android.graphics.Bitmap
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableFloatStateOf
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.pressKey
import com.brasa.tv.R
import com.brasa.tv.app.BrasaUiState
import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.HomeResponse
import com.brasa.tv.core.model.HomeRow
import com.brasa.tv.core.model.KidsPolicy
import com.brasa.tv.core.model.Profile
import com.brasa.tv.designsystem.BrasaTheme
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w960dp-h540dp-land-xhdpi", application = Application::class)
class KidsHomeReviewTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun greetingAndActionsFitTheFourSupportedScales() {
        val scale = mutableFloatStateOf(.8f)
        val profile = Profile(id = "alex", name = "Alex", kind = "kids", kidsPolicy = KidsPolicy(variant = "little"))
        val hero = CatalogItem(id = "lua", mediaKey = "movie:lua", title = "Viagem à Lua",
            poster = "android.resource://com.brasa.tv/${R.drawable.kids_avatar_05}")
        val home = HomeResponse(profile, listOf(HomeRow("movies", "Filmes", "movies", listOf(hero))))
        var selected = false
        compose.setContent {
            BrasaTheme(uiScale = scale.floatValue) {
                val input = LocalInputModeManager.current
                SideEffect { input.requestInputMode(InputMode.Keyboard) }
                KidsHomeScreen(BrasaUiState(profile = profile, home = home), {}, { selected = it == hero },
                    {}, {}, {}, {}, {}, {}, {}, {})
            }
        }
        for (value in listOf(.8f, .9f, 1f, 1.1f)) {
            compose.runOnIdle { scale.floatValue = value }
            compose.onNodeWithText("Oi, Alex!").assertIsDisplayed()
            compose.onNodeWithText("Surpreenda-me").assertIsDisplayed()
            compose.onNodeWithText("Buscar").assertDoesNotExist()
            System.getenv("BRASA_KIDS_CAPTURE_DIR")?.let { directory ->
                val image = compose.runOnIdle {
                    val view = compose.activity.window.decorView
                    Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
                }
                val file = File(directory, "kids-tv-${(value * 100).toInt()}.png")
                file.parentFile?.mkdirs()
                file.outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
            }
        }
        val play = compose.onNodeWithText("Assistir", substring = false)
        play.performSemanticsAction(SemanticsActions.RequestFocus)
        play.assertIsFocused().performKeyInput { pressKey(Key.DirectionRight) }
        compose.onNodeWithText("Surpreenda-me").assertIsFocused().performKeyInput { pressKey(Key.DirectionLeft) }
        play.assertIsFocused().performClick()
        compose.runOnIdle { assertTrue(selected) }
    }

    @Test fun emptyCatalogShowsAHelpfulMessage() {
        val profile = Profile(id = "alex", name = "Alex", kind = "kids")
        compose.setContent {
            BrasaTheme {
                KidsHomeScreen(BrasaUiState(profile = profile, home = HomeResponse(profile)),
                    {}, {}, {}, {}, {}, {}, {}, {}, {}, {})
            }
        }
        compose.onNodeWithText("Novas aventuras aparecem aqui", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Surpreenda-me").assertDoesNotExist()
    }
}
