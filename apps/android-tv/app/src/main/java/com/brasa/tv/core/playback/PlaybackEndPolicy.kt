package com.brasa.tv.core.playback

import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.PlaybackMarker
import com.brasa.tv.core.model.genreIdentity
import com.brasa.tv.core.model.isWatched

object PlaybackEndPolicy {
    const val COUNTDOWN_SECONDS = 5

    fun creditsVisible(mediaKey: String, markers: List<PlaybackMarker>, position: Long, duration: Long): Boolean =
        mediaKey.startsWith("movie:") && markers.any {
            it.kind == "credits" && it.source in setOf("manual", "embedded-chapter") &&
                it.startMs >= 0 && it.endMs > it.startMs && it.endMs <= duration &&
                position >= it.startMs && position < it.endMs
        }

    // The supplied catalog is already restricted to the active profile.
    fun recommendations(selected: CatalogItem?, movies: List<CatalogItem>): List<CatalogItem> {
        val genres = selected?.genres.orEmpty().map(::genreIdentity).toSet()
        return movies.asSequence()
            .filter { it.type == "movie" && it.mediaKey.isNotBlank() && it.mediaKey != selected?.mediaKey &&
                !it.hiddenSuggestion && it.reaction != "not-for-me" }
            .distinctBy { it.mediaKey }
            .sortedWith(compareBy<CatalogItem> { it.isWatched() }
                .thenByDescending { candidate -> candidate.genres.count { genreIdentity(it) in genres } }
                .thenByDescending { it.inMyList }
                .thenByDescending { it.rating ?: 0.0 })
            .take(3).toList()
    }
}
