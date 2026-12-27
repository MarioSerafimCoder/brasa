@file:androidx.media3.common.util.UnstableApi
package com.brasa.tv.feature.player

import android.app.Application
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.exoplayer.ExoPlayer
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PlayerNavigationLifecycleTest {
    @get:Rule val compose = createComposeRule()

    @Test fun navigationEntranceDoesNotPausePlayback() {
        lateinit var player: ExoPlayer
        lateinit var entry: LifecycleRegistry
        var saves = 0
        compose.setContent {
            val context = LocalContext.current
            player = remember { ExoPlayer.Builder(context).build().apply { play() } }
            val navigationOwner = remember {
                object : LifecycleOwner {
                    override val lifecycle = LifecycleRegistry(this).apply {
                        currentState = Lifecycle.State.STARTED
                    }
                }.also { entry = it.lifecycle }
            }
            DisposableEffect(player) { onDispose { player.release() } }
            CompositionLocalProvider(LocalLifecycleOwner provides navigationOwner) {
                PlayerLifecycleEffect(player, { saves++ }, {}, {})
            }
        }
        compose.runOnIdle {
            assertTrue("Entering a destination must keep the requested playback", player.playWhenReady)
            assertEquals(0, saves)
            entry.currentState = Lifecycle.State.RESUMED
        }
        compose.runOnIdle {
            assertTrue(player.playWhenReady)
            // A navigation-only transition also does not mean app background.
            entry.currentState = Lifecycle.State.STARTED
        }
        compose.runOnIdle { assertTrue(player.playWhenReady); assertEquals(0, saves) }
    }
}
