package com.brasa.tv.core.playback

import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.PlaybackMarker
import org.junit.Assert.*
import org.junit.Test

class PlaybackEndPolicyTest {
    @Test fun creditsRequireTrustedMarkerAndDisappearBeforePostCreditsScene() {
        val marker = PlaybackMarker("credits", 900_000, 980_000, "manual")
        fun visible(position: Long, media: String = "movie:1", markers: List<PlaybackMarker> = listOf(marker)) =
            PlaybackEndPolicy.creditsVisible(media, markers, position, 1_000_000)
        assertFalse(visible(899_999))
        assertTrue(visible(900_000))
        assertFalse(visible(980_000))
        assertFalse(visible(950_000, "episode:1"))
        assertFalse(visible(950_000, markers = listOf(marker.copy(source = "guess"))))
        assertFalse(visible(999_000, markers = emptyList()))
        assertFalse(visible(950_000, markers = listOf(marker.copy(endMs = 1_000_001))))
    }
    @Test fun suggestionsRespectProfileChoicesAndRankUnwatchedSimilarMoviesFirst() {
        fun movie(key: String, genre: String = "Drama") = CatalogItem(mediaKey = key, genres = listOf(genre))
        val current = movie("movie:current", "Ação")
        val similar = movie("movie:similar", "Acao")
        val fallback = movie("movie:other")
        val watched = movie("movie:watched", "Ação").copy(completed = true)
        val result = PlaybackEndPolicy.recommendations(current, listOf(
            current, watched, fallback, similar, similar,
            movie("movie:hidden").copy(hiddenSuggestion = true),
            movie("movie:disliked").copy(reaction = "not-for-me"),
            movie("series:1").copy(type = "series")))
        assertEquals(listOf(similar, fallback, watched), result)
    }
}
