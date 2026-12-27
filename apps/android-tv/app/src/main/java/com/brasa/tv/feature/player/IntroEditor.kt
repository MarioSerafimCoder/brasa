@file:androidx.media3.common.util.UnstableApi

package com.brasa.tv.feature.player

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.media3.exoplayer.ExoPlayer
import androidx.tv.material3.Text
import com.brasa.tv.core.di.AppContainer
import com.brasa.tv.core.model.IntroEdit
import com.brasa.tv.core.model.PlaybackInfo
import com.brasa.tv.core.model.PlaybackMarker
import com.brasa.tv.core.playback.PlaybackTimeline
import com.brasa.tv.designsystem.BrasaButton
import com.brasa.tv.designsystem.BrasaSurface
import com.brasa.tv.designsystem.BrasaText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal class IntroEditorState {
    var start by mutableStateOf<Long?>(null)
    var end by mutableStateOf<Long?>(null)
    var saving by mutableStateOf(false)
    var failure by mutableStateOf("")
}

@Composable
internal fun IntroEditorButton(
    editor: IntroEditorState,
    info: PlaybackInfo,
    player: ExoPlayer,
    onNotice: (String) -> Unit,
) {
    BrasaButton(if (editor.start == null) "Marcar início da abertura" else "Marcar fim da abertura", {
        val position = PlaybackTimeline.absolutePosition(info, player.currentPosition)
        val start = editor.start
        if (start == null) {
            editor.start = position
            onNotice("Início marcado. Avance até o fim da abertura.")
        } else if (position <= start) {
            onNotice("Avance além do início da abertura.")
        } else {
            player.pause()
            editor.end = position
        }
    })
    if (editor.start != null) BrasaButton("Limpar marcação", { editor.start = null })
}

@Composable
internal fun IntroEditorConfirmation(
    editor: IntroEditorState,
    info: PlaybackInfo,
    profileId: String,
    serverBaseUrl: String,
    container: AppContainer,
    onMarkersSaved: (List<PlaybackMarker>) -> Unit,
    onNotice: (String) -> Unit,
) {
    val start = editor.start ?: return
    val end = editor.end ?: return
    val scope = rememberCoroutineScope()
    val first = remember { FocusRequester() }
    fun close() {
        if (editor.saving) return
        editor.end = null
        editor.failure = ""
    }
    fun save(toSeason: Boolean) {
        if (editor.saving) return
        editor.saving = true
        editor.failure = ""
        scope.launch {
            try {
                val result = container.api.saveIntro(serverBaseUrl, profileId, info.mediaKey,
                    IntroEdit(start, end, info.playbackRevision, toSeason))
                onMarkersSaved(result.markers)
                editor.saving = false
                close()
                editor.start = null
                onNotice(if (result.appliedToSeason) "Abertura salva para a temporada." else "Abertura salva para este episódio.")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                editor.failure = failure.message ?: "Não foi possível salvar a abertura."
            } finally {
                editor.saving = false
            }
        }
    }
    Dialog(onDismissRequest = ::close) {
        Column(
            Modifier.widthIn(min = 330.dp).background(BrasaSurface, RoundedCornerShape(16.dp)).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("Salvar abertura?", color = BrasaText)
            Text("${formatIntroTime(start)} a ${formatIntroTime(end)}", color = BrasaText)
            if (editor.failure.isNotBlank()) Text(editor.failure, color = BrasaText)
            BrasaButton("Só neste episódio", { save(false) }, Modifier.focusRequester(first), enabled = !editor.saving)
            BrasaButton("Aplicar à temporada", { save(true) }, enabled = !editor.saving)
            BrasaButton("Voltar", ::close, enabled = !editor.saving)
        }
    }
    LaunchedEffect(Unit) { first.requestFocus() }
}

private fun formatIntroTime(milliseconds: Long): String {
    val seconds = milliseconds / 1000
    return "%d:%02d".format(seconds / 60, seconds % 60)
}
