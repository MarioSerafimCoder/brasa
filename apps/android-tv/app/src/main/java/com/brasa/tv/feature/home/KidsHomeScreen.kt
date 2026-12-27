package com.brasa.tv.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import com.brasa.tv.designsystem.rememberCatalogFocus
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Text
import coil3.compose.AsyncImage
import com.brasa.tv.app.BrasaUiState
import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.playableItem
import com.brasa.tv.core.model.HomeRow
import com.brasa.tv.designsystem.BrasaButton
import com.brasa.tv.designsystem.BrasaButtonStyle
import com.brasa.tv.designsystem.BrasaIcon
import com.brasa.tv.designsystem.BrasaLogo
import com.brasa.tv.designsystem.BrasaSpacing
import com.brasa.tv.designsystem.MediaCard
import com.brasa.tv.designsystem.MediaCardFormat
import com.brasa.tv.designsystem.SectionHeading
import kotlinx.coroutines.delay

private val KidsBackground = Color(0xFF07152A)
private val KidsBlue = Color(0xFF36B8FF)
private val KidsPurple = Color(0xFF7758FF)
private val KidsYellow = Color(0xFFFFD95A)

@Composable
fun KidsHomeScreen(
    state: BrasaUiState,
    onItem: (CatalogItem) -> Unit,
    onPlay: (CatalogItem) -> Unit,
    onPrefetch: (CatalogItem) -> Unit,
    onSearch: () -> Unit,
    onMovies: () -> Unit,
    onSeries: () -> Unit,
    onCollections: () -> Unit,
    onProfiles: () -> Unit,
    onSeeMore: (HomeRow) -> Unit,
    onSurprise: () -> Unit,
) {
    val home = state.home ?: return
    val variant = state.profile?.kidsPolicy?.variant ?: "explorer"
    val little = variant == "little"
    val teen = variant == "teen"
    val accent = when (variant) {
        "teen" -> KidsBlue
        "preteen" -> Color(0xFFBCA9FF)
        else -> KidsYellow
    }
    val heroCandidates = home.rows.filter { it.type !in listOf("character", "category") }.flatMap(HomeRow::items)
        .distinctBy { it.mediaKey }.sortedBy { it.backdrop.isBlank() && it.poster.isBlank() }
    var heroKey by rememberSaveable(state.profile?.id) { mutableStateOf("") }
    val hero = heroCandidates.firstOrNull { it.mediaKey == heroKey } ?: heroCandidates.firstOrNull()
    LaunchedEffect(hero?.mediaKey) { heroKey = hero?.mediaKey.orEmpty() }
    val firstFocus = remember { FocusRequester() }
    val listState = rememberLazyListState()
    val focusMemory = rememberCatalogFocus("kids-home:${state.profile?.id}")
    var initialFocusSet by rememberSaveable(state.profile?.id) { mutableStateOf(false) }
    val restorationKeys = listOf("hero-play", "hero-details") + home.rows.flatMap { row -> listOf("row:${row.id}") + row.items.map { "${row.id}:${it.mediaKey.ifBlank { it.id }}" } }
    focusMemory.RestoreItems(restorationKeys) { index ->
        val key = restorationKeys[index]
        val row = home.rows.indexOfFirst { key == "row:${it.id}" || key.startsWith("${it.id}:") }
        listState.scrollToItem(if (row < 0) 0 else row + 1)
    }
    LaunchedEffect(state.profile?.id, hero?.mediaKey) {
        if (initialFocusSet || hero == null || focusMemory.selectedKey.isNotBlank()) return@LaunchedEffect
        listState.scrollToItem(0)
        delay(80)
        runCatching { firstFocus.requestFocus() }
        initialFocusSet = true
    }
    LaunchedEffect(hero?.mediaKey) { hero?.let(onPrefetch) }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(
            if (teen) Color(0xFF101827) else KidsBackground,
        ),
        state = listState,
        contentPadding = PaddingValues(bottom = 54.dp),
    ) {
        item {
            Column(Modifier.fillMaxWidth().padding(horizontal = BrasaSpacing.safe, vertical = 18.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    BrasaLogo()
                    Spacer(Modifier.width(24.dp))
                    Text("Oi, ${state.profile?.name.orEmpty()}!", color = accent, fontSize = 25.sp, fontWeight = FontWeight.ExtraBold)
                    Spacer(Modifier.weight(1f))
                    if (state.home?.rows?.any { it.type == "movies" && it.items.isNotEmpty() } == true)
                        BrasaButton("Filmes", onMovies, style = BrasaButtonStyle.Ghost)
                    if (state.home?.rows?.any { it.type == "series" && it.items.isNotEmpty() } == true)
                        BrasaButton("Séries", onSeries, style = BrasaButtonStyle.Ghost)
                    if (!little) {
                        BrasaButton("Coleções", onCollections, style = BrasaButtonStyle.Ghost)
                        BrasaButton("Buscar", onSearch, style = BrasaButtonStyle.Ghost, leadingIcon = BrasaIcon.Search)
                    }
                    BrasaButton("Perfis", onProfiles, style = BrasaButtonStyle.Secondary)
                }
                Spacer(Modifier.height(16.dp))
                val message = state.operations.home.message
                if (message.isNotBlank()) Text(message, color = accent, fontSize = 16.sp)
                if (hero == null) {
                    Text("Novas aventuras aparecem aqui quando um responsável libera títulos.", color = Color.White, fontSize = 22.sp)
                } else Box(
                    Modifier.fillMaxWidth().height(if (little) 354.dp else 310.dp).background(
                        Brush.linearGradient(listOf(KidsPurple.copy(alpha = .72f), KidsBlue.copy(alpha = .34f), Color.Transparent)),
                        androidx.compose.foundation.shape.RoundedCornerShape(28.dp),
                    ),
                ) {
                    if (hero.backdrop.isNotBlank() || hero.poster.isNotBlank()) {
                        AsyncImage(
                            model = hero.backdrop.ifBlank { hero.poster },
                            contentDescription = hero.title,
                            modifier = Modifier.fillMaxSize(),
                            contentScale = ContentScale.Crop,
                        )
                    }
                    Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(KidsBackground.copy(alpha = .98f), KidsBackground.copy(alpha = .72f), Color.Transparent))))
                    Column(Modifier.align(Alignment.CenterStart).padding(34.dp).width(520.dp)) {
                        Text(hero.title, color = Color.White, fontSize = 43.sp, lineHeight = 47.sp, fontWeight = FontWeight.Black, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Spacer(Modifier.height(12.dp))
                        if (!little) Text(hero.overview, color = Color.White.copy(alpha = .86f), fontSize = 17.sp, lineHeight = 23.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Spacer(Modifier.height(18.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            BrasaButton("Assistir", { focusMemory.select("hero-play"); onPlay(hero) }, focusMemory.modifier("hero-play").focusRequester(firstFocus), style = BrasaButtonStyle.Primary, leadingIcon = BrasaIcon.Play)
                            BrasaButton("Surpreenda-me", { focusMemory.select("hero-details"); onSurprise() }, modifier = focusMemory.modifier("hero-details"))
                        }
                    }
                }
            }
        }
        items(home.rows, key = { "kids-${it.id}" }) { row ->
            if (row.items.isNotEmpty()) {
                SectionHeading(
                    kidsTitle(row.title),
                    Modifier.padding(start = BrasaSpacing.safe, end = BrasaSpacing.safe, top = 18.dp, bottom = 8.dp),
                    action = if (row.type in listOf("character", "category")) null else "Ver tudo  ›",
                    onAction = { focusMemory.select("row:${row.id}"); onSeeMore(row) },
                    actionModifier = focusMemory.modifier("row:${row.id}"),
                )
                LazyRow(
                    state = rememberLazyListState().also { rowState ->
                        focusMemory.RestoreItems(row.items.map { "${row.id}:${it.mediaKey.ifBlank { it.id }}" }, fallback = false) { rowState.scrollToItem(it) }
                    },
                    contentPadding = PaddingValues(horizontal = BrasaSpacing.safe, vertical = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(20.dp),
                ) {
                    items(if (little) row.items.take(8) else row.items, key = { it.mediaKey.ifBlank { it.id } }) { item ->
                        val key = "${row.id}:${item.mediaKey.ifBlank { item.id }}"
                        MediaCard(item, { focusMemory.select(key); if (row.type == "new-episodes") onPlay(item.playableItem()) else onItem(item) }, modifier = focusMemory.modifier(key), format = MediaCardFormat.Landscape, onFocused = { if (item.type != "kids-group") onPrefetch(item) })
                    }
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }
}

private fun kidsTitle(value: String) = when {
    value.contains("continuar", true) -> "Continuar a diversão"
    value.contains("recent", true) || value.contains("adicionado", true) -> "Novas aventuras"
    value.contains("filme", true) -> "Filmes para curtir"
    value.contains("série", true) -> "Séries para maratonar"
    value.contains("lista", true) || value.contains("favorit", true) -> "Meus favoritos"
    else -> value
}
