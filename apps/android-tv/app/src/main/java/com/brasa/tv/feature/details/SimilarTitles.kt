package com.brasa.tv.feature.details

import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.genreIdentity
import com.brasa.tv.core.model.isWatched

/** Candidates are supplied by the catalog already restricted to the active profile. */
internal fun similarTitles(item: CatalogItem, candidates: List<CatalogItem>): List<CatalogItem> {
    val genres = item.genres.map(::genreIdentity).toSet()
    fun affinity(candidate: CatalogItem) = candidate.genres.count { genreIdentity(it) in genres }
    return candidates.asSequence()
        .filter { it.mediaKey.isNotBlank() && it.mediaKey != item.mediaKey && !it.hiddenSuggestion && it.reaction != "not-for-me" && affinity(it) > 0 }
        .distinctBy { it.mediaKey }
        .sortedWith(compareByDescending<CatalogItem> { affinity(it) }
            .thenByDescending { it.type == item.type }
            .thenBy { it.isWatched() }
            .thenByDescending { it.rating ?: 0.0 })
        .take(12).toList()
}
