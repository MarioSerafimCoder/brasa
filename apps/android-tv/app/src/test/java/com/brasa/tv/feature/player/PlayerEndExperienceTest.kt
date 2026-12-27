@file:androidx.media3.common.util.UnstableApi

package com.brasa.tv.feature.player

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.media3.exoplayer.ExoPlayer
import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.PlaybackInfo
import com.brasa.tv.core.model.PlaybackMarker
import com.brasa.tv.data.storage.AppSettings
import com.brasa.tv.designsystem.BrasaTheme
import com.brasa.tv.feature.library.RemoteInputMode
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w960dp-h540dp-land-xhdpi", application = Application::class)
class PlayerEndExperienceTest {
    @get:Rule val compose = createComposeRule()
    private lateinit var controls: PlayerControlsState
    private lateinit var renderView: android.view.View
    private var foreground by mutableStateOf(true)
    private var scale by mutableStateOf(1f)
    private var opens = 0
    private val next = CatalogItem(mediaKey = "episode:next", type = "episode", title = "A próxima aventura", seasonNumber = 2, episodeNumber = 1)

    private fun show(info: PlaybackInfo = PlaybackInfo(mediaKey = "episode:current", nextEpisode = next), autoplay: Boolean = true, ended: Boolean = true) {
        compose.setContent {
            val context = LocalContext.current
            renderView = LocalView.current
            val player = remember { ExoPlayer.Builder(context).build() }
            DisposableEffect(player) { onDispose { player.release() } }
            controls = remember { PlayerControlsState(player, info).apply { this.ended.value = ended } }
            val settings = AppSettings(autoplayNext = autoplay)
            val open: (CatalogItem) -> Unit = { if (!controls.nextRequested.value) { controls.nextRequested.value = true; opens++ } }
            BrasaTheme(uiScale = scale) {
                RemoteInputMode()
                PlayerEndEffects(info, settings, controls, foreground, true, open)
                Box(Modifier.fillMaxSize()) {
                    PlayerEndPanel(info, CatalogItem(title = "Filme atual"), listOf(CatalogItem(mediaKey = "movie:other", title = "Outro filme")), settings, controls,
                        PlayerOverlayActions({}, {}, { _, _ -> }, {}, {}, {}, open, { _, _ -> }))
                }
            }
        }
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        settle()
    }

    private fun settle() {
        repeat(3) { compose.mainClock.advanceTimeByFrame(); compose.waitForIdle() }
    }

    private fun snapshot(name: String) {
        val output = File("build/outputs/player-review/$name.png")
        requireNotNull(output.parentFile).mkdirs()
        compose.runOnIdle {
            val bitmap = android.graphics.Bitmap.createBitmap(renderView.width, renderView.height, android.graphics.Bitmap.Config.ARGB_8888)
            renderView.draw(android.graphics.Canvas(bitmap))
            output.outputStream().use { stream -> bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, stream) }
            bitmap.recycle()
        }
    }

    @Test fun nextEpisodeStartsAfterFiveSecondsOnlyOnce() {
        show()
        compose.onNodeWithText("Cancelar contagem").assertIsFocused()
        snapshot("next-episode")
        compose.mainClock.advanceTimeBy(4_000)
        compose.runOnIdle { assertEquals(0, opens) }
        compose.mainClock.advanceTimeBy(1_100)
        compose.runOnIdle { assertEquals(1, opens) }
        compose.mainClock.advanceTimeBy(10_000)
        compose.runOnIdle { assertEquals(1, opens) }
    }
    @Test fun cancellationKeepsManualPlayAvailable() {
        show()
        compose.onNodeWithText("Cancelar contagem").performClick()
        compose.mainClock.advanceTimeBy(10_000)
        compose.runOnIdle { assertEquals(0, opens) }
        compose.onNodeWithText("Reproduzir agora").performClick()
        compose.runOnIdle { assertEquals(1, opens) }
    }
    @Test fun backgroundStopsCountdownAndForegroundRestartsFullFiveSeconds() {
        show()
        compose.mainClock.advanceTimeBy(2_000)
        compose.runOnIdle { foreground = false }
        settle()
        compose.mainClock.advanceTimeBy(10_000)
        compose.runOnIdle { assertEquals(0, opens); foreground = true }
        settle()
        compose.mainClock.advanceTimeBy(4_000)
        compose.runOnIdle { assertEquals(0, opens) }
        compose.mainClock.advanceTimeBy(1_200)
        compose.runOnIdle { assertEquals(1, opens) }
    }
    @Test fun disabledAutoplayNeverStartsAnotherTitle() {
        show(autoplay = false)
        compose.mainClock.advanceTimeBy(10_000)
        compose.runOnIdle { assertEquals(0, opens) }
        compose.onNodeWithText("Reproduzir agora").assertIsFocused()
    }
    @Test fun creditsStayDismissedAndDoNotStartRecommendedMovie() {
        show(PlaybackInfo(mediaKey = "movie:current", duration = 1_000_000,
            markers = listOf(PlaybackMarker("credits", 900_000, 980_000, "manual"))), ended = false)
        compose.runOnIdle { controls.position.longValue = 910_000 }
        settle()
        compose.mainClock.advanceTimeBy(100)
        snapshot("movie-credits")
        compose.onNodeWithText("Continuar assistindo aos créditos").assertIsDisplayed().performClick()
        compose.mainClock.advanceTimeBy(10_000)
        compose.onNodeWithText("O que assistir a seguir").assertDoesNotExist()
        compose.runOnIdle { assertEquals(0, opens); controls.ended.value = true }
        settle()
        compose.mainClock.advanceTimeBy(100)
        compose.onNodeWithText("Filmes para assistir a seguir").assertIsDisplayed()
    }
    @Test fun finalEpisodeAndMovieCardsRemainAccessibleAtEveryScale() {
        show(PlaybackInfo(mediaKey = "episode:final"))
        listOf(.8f, .9f, 1f, 1.1f).forEach { value ->
            compose.runOnIdle { scale = value }
            compose.mainClock.advanceTimeBy(500)
            compose.onNodeWithText("Você chegou ao último episódio disponível").assertIsDisplayed()
            compose.onNodeWithText("Outro filme").assertIsDisplayed()
            compose.onNodeWithText("Voltar").assertIsDisplayed()
        }
        compose.mainClock.advanceTimeBy(10_000)
        compose.runOnIdle { assertEquals(0, opens) }
    }
}
