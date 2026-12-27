@file:androidx.media3.common.util.UnstableApi

package com.brasa.tv.feature.player

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Text
import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.PlaybackInfo
import com.brasa.tv.data.storage.AppSettings
import com.brasa.tv.designsystem.*

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BoxScope.PlayerEndPanel(
    info: PlaybackInfo,
    selected: CatalogItem?,
    related: List<CatalogItem>,
    settings: AppSettings,
    controls: PlayerControlsState,
    actions: PlayerOverlayActions,
) {
    val ended by controls.ended
    val credits by controls.creditsVisible
    val seconds by controls.autoNextSeconds
    var cancelled by controls.autoNextCancelled
    val requested by controls.nextRequested
    if (!ended && !credits) return
    val next = info.nextEpisode
    val counting = settings.autoplayNext && !cancelled && !requested
    Column(
        Modifier.align(if (credits) Alignment.BottomCenter else Alignment.Center)
            .padding(20.dp).widthIn(max = 860.dp).fillMaxWidth()
            .background(BrasaSurface.copy(alpha = .96f), RoundedCornerShape(16.dp))
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (next != null && ended) {
            Text("Próximo episódio", color = Color.White, fontSize = 28.sp, fontWeight = FontWeight.Bold)
            Text(
                listOfNotNull(next.seasonNumber?.let { "Temporada $it" }, next.episodeNumber?.let { "Episódio $it" }, next.title)
                    .joinToString(" · "),
                color = BrasaTextMuted, fontSize = 18.sp,
            )
            Text(
                when {
                    requested -> "Abrindo próximo episódio…"
                    counting -> "Reprodução automática em $seconds s"
                    cancelled -> "Reprodução automática cancelada"
                    else -> "Escolha quando continuar"
                }, color = BrasaOrange, fontSize = 18.sp,
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                BrasaButton("Reproduzir agora", { actions.onNext(next) },
                    if (!counting) Modifier.focusRequester(controls.endFocus) else Modifier,
                    enabled = !requested, style = BrasaButtonStyle.Primary, leadingIcon = BrasaIcon.Play)
                if (counting) BrasaButton("Cancelar contagem", { cancelled = true }, Modifier.focusRequester(controls.endFocus))
                BrasaButton("Voltar à série", actions.exit)
            }
        } else {
            Text(
                if (credits) "O que assistir a seguir"
                else if (info.mediaKey.startsWith("episode:")) "Você chegou ao último episódio disponível"
                else "Você terminou ${selected?.title.orEmpty()}",
                color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold,
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (credits) {
                    BrasaButton("Continuar assistindo aos créditos", { controls.creditsDismissed.value = true },
                        Modifier.focusRequester(controls.endFocus), style = BrasaButtonStyle.Primary)
                } else {
                    BrasaButton("Voltar", actions.exit, Modifier.focusRequester(controls.endFocus), style = BrasaButtonStyle.Primary)
                    BrasaButton("Gostei", { actions.onSignal("like", true) })
                    BrasaButton("Não é para mim", { actions.onSignal("not-for-me", true) })
                }
            }
            if (related.isNotEmpty()) {
                if (!credits) Text("Filmes para assistir a seguir", color = BrasaTextMuted, fontSize = 16.sp)
                LazyRow(contentPadding = PaddingValues(6.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    items(related, key = { it.mediaKey }) { candidate ->
                        MediaCard(candidate, { if (!requested) actions.onNext(candidate) },
                            Modifier.width(220.dp), format = MediaCardFormat.Landscape)
                    }
                }
            }
            if (credits) Text("Os créditos continuam. Voltar fecha as sugestões.", color = BrasaTextMuted, fontSize = 13.sp)
        }
    }
}
