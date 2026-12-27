@file:androidx.media3.common.util.UnstableApi

package com.brasa.tv.feature.player

import androidx.compose.runtime.*
import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.PlaybackInfo
import com.brasa.tv.core.playback.PlaybackEndPolicy
import com.brasa.tv.data.storage.AppSettings
import kotlinx.coroutines.delay

@Composable
internal fun PlayerEndEffects(
    info: PlaybackInfo,
    settings: AppSettings,
    controls: PlayerControlsState,
    foreground: Boolean,
    healthy: Boolean,
    onNext: (CatalogItem) -> Unit,
) {
    val ended by controls.ended
    val cancelled by controls.autoNextCancelled
    val requested by controls.nextRequested
    val position by controls.position
    val duration by controls.duration
    val dismissed by controls.creditsDismissed
    var seconds by controls.autoNextSeconds
    val playNext by rememberUpdatedState(onNext)
    val credits = !ended && !dismissed && healthy &&
        controls.trackDialogType.value == null && !controls.technicalInfoVisible.value &&
        PlaybackEndPolicy.creditsVisible(info.mediaKey, info.markers, position, duration)
    LaunchedEffect(credits) { controls.creditsVisible.value = credits }

    LaunchedEffect(ended, credits, cancelled, settings.autoplayNext, foreground) {
        if (foreground && (ended || credits)) {
            withFrameNanos {}
            runCatching { controls.endFocus.requestFocus() }
        } else if (foreground) {
            withFrameNanos {}
            runCatching {
                if (controls.controlsVisible.value) controls.playFocus.requestFocus()
                else controls.rootFocus.requestFocus()
            }
        }
    }
    LaunchedEffect(ended, settings.autoplayNext, cancelled, requested, info.nextEpisode?.mediaKey, foreground, healthy) {
        // Always grant five full seconds after returning from background or an interruption.
        seconds = PlaybackEndPolicy.COUNTDOWN_SECONDS
        val next = info.nextEpisode
        if (!ended || !foreground || !healthy || !settings.autoplayNext || cancelled || requested || next == null)
            return@LaunchedEffect
        while (seconds > 0) {
            delay(1_000)
            seconds--
        }
        if (!controls.autoNextCancelled.value && !controls.nextRequested.value) playNext(next)
    }
}
