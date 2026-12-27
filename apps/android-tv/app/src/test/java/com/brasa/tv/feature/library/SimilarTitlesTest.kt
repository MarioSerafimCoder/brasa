package com.brasa.tv.feature.library

import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.feature.details.similarTitles
import org.junit.Assert.*
import org.junit.Test

class SimilarTitlesTest {
    @Test fun excludesHiddenDislikedUnrelatedAndCurrentTitlesAndRanksAffinity() {
        val current = CatalogItem(mediaKey="series:current", type="series", genres=listOf("Drama", "Comédia"))
        val strong = current.copy(mediaKey="series:strong")
        val weak = current.copy(mediaKey="movie:weak", type="movie", genres=listOf("Drama"))
        val candidates = listOf(current, weak, strong, strong, strong.copy(mediaKey="series:hidden", hiddenSuggestion=true),
            strong.copy(mediaKey="series:disliked", reaction="not-for-me"), strong.copy(mediaKey="series:unrelated", genres=listOf("Terror")))
        assertEquals(listOf(strong, weak), similarTitles(current, candidates))
    }
}
