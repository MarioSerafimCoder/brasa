package com.brasa.tv.app

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.brasa.tv.app.OperationDomain.*
import com.brasa.tv.core.model.CatalogItem
import com.brasa.tv.core.model.HomeRow
import com.brasa.tv.core.model.Profile
import com.brasa.tv.core.model.WatchProgress
import com.brasa.tv.core.playback.PlaybackCoordinator
import com.brasa.tv.data.repository.BrasaRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class BrasaViewModel(
    private val repository: BrasaRepository,
    private val playbackCoordinator: PlaybackCoordinator,
) : ViewModel() {
    private val mutable = MutableStateFlow(BrasaUiState())
    val state: StateFlow<BrasaUiState> = mutable.asStateFlow()
    private val operations = OperationTracker {
        mutable.value = mutable.value.copy(operations = it)
    }
    private val favoriteMutex = Mutex()
    private var homeJob: Job? = null
    private var catalogJob: Job? = null
    private var detailsJob: Job? = null
    private var rowJob: Job? = null
    private var pairingJob: Job? = null
    private var libraryScanJob: Job? = null
    private var searchJob: Job? = null
    private var searchQuery = ""
    private var metadataPrefetchJob: Job? = null
    private var mediaPreloadJob: Job? = null
    private var playbackPreparationJob: Job? = null
    private var playbackRequestJob: Job? = null
    private var playbackGeneration = 0L
    private var preloadMediaKey: String = ""

    fun enablePreview(page: String = "home") {
        mutable.value = PreviewCatalog.state(page)
    }

    fun restore(onReady: (Boolean) -> Unit) =
        launch(Session) {
            val info = repository.restore()
            mutable.value =
                mutable.value.copy(server = info, paired = info != null, connectionProblem = null)
            onReady(info != null)
        }

    fun connect(address: String, onReady: (Boolean) -> Unit) =
        launch(Session) {
            val info = repository.connect(address)
            val paired = repository.isPaired()
            mutable.value =
                mutable.value.copy(server = info, paired = paired, connectionProblem = null)
            onReady(paired)
        }

    fun startPairing(deviceName: String, onApproved: () -> Unit) {
        pairingJob?.cancel()
        pairingJob =
            launch(Session) {
                repository.pair(deviceName) { status ->
                    mutable.value = mutable.value.copy(pairing = status)
                }
                mutable.value = mutable.value.copy(paired = true, connectionProblem = null)
                onApproved()
            }
    }

    fun stopPairing() {
        pairingJob?.cancel()
        pairingJob = null
    }

    fun loadProfiles(onLoaded: (List<Profile>) -> Unit) =
        launch(Session) {
            if (mutable.value.previewMode) {
                onLoaded(mutable.value.profiles)
                return@launch
            }
            val profiles = repository.profiles()
            mutable.value = mutable.value.copy(profiles = profiles)
            onLoaded(profiles)
        }

    private var pendingProfile: Profile? = null
    private var parentalPin = ""
    private var profilePin = ""

    fun requestProfile(profile: Profile, onChallenge: (String) -> Unit, onReady: () -> Unit) {
        cancelProfileSelection()
        pendingProfile = profile
        authorizePendingProfile(onChallenge, onReady)
    }

    fun cancelProfileSelection() {
        pendingProfile = null
        parentalPin = ""
        profilePin = ""
    }

    fun confirmProfile(challenge: String, value: String, onChallenge: (String) -> Unit, onReady: () -> Unit) {
        if (challenge == "parental") parentalPin = value else profilePin = value
        authorizePendingProfile(onChallenge, onReady)
    }

    fun resumeChildProfile(profiles: List<Profile>, onReady: () -> Unit) = launch(Session) {
        val session = repository.profileSession()
        if (!session.resume || mutable.value.profile != null) return@launch
        val profile = profiles.find { it.id == session.activeProfileId && it.kind == "kids" } ?: return@launch
        val result = repository.authorizeProfile(profile.id, "", "")
        if (result.valid) activateProfile(result.profile ?: profile, onReady)
    }

    private fun authorizePendingProfile(onChallenge: (String) -> Unit, onReady: () -> Unit) = launch(Session) {
        val profile = pendingProfile ?: return@launch
        if (mutable.value.previewMode) {
            activateProfile(profile, onReady)
            return@launch
        }
        try {
            val result = repository.authorizeProfile(profile.id, parentalPin, profilePin)
            if (pendingProfile?.id != profile.id) return@launch
            if (result.valid) activateProfile(result.profile ?: profile, onReady)
            else onChallenge(result.challenge)
        } catch (failure: com.brasa.tv.core.network.BrasaApiException) {
            profilePin = ""
            parentalPin = ""
            operations.message(Session, failure.message.orEmpty())
            onChallenge(if (failure.status == 429) "parental" else "retry")
        }
    }

    private suspend fun activateProfile(profile: Profile, onReady: () -> Unit) {
        cancelProfileSelection()
        operations.reset()
        homeJob?.cancel()
        catalogJob?.cancel()
        detailsJob?.cancel()
        rowJob?.cancel()
        searchJob?.cancel()
        cancelPreload()
        cancelPlaybackPreparation()
        playbackCoordinator.clear()
        if (!mutable.value.previewMode) repository.selectProfile(profile.id)
        mutable.value = mutable.value.copy(
            profile = profile, requiresProfileSelection = false, home = null, catalog = null, searchResults = emptyList(),
            selected = null, playbackItem = null, playback = null, selectedRow = null,
            searching = false, nextSearchOffset = null, searchError = "",
        )
        onReady()
    }

    fun openKidsGroup(item: CatalogItem, onReady: () -> Unit) = launch(Home) {
        val profile = mutable.value.profile?.takeIf { it.kind == "kids" } ?: return@launch
        val row = repository.kidsGroup(profile.id,item.id)
        if (mutable.value.profile?.id == profile.id) {
            selectRow(row)
            onReady()
        }
    }

    fun kidsSurprise(onReady: () -> Unit) = launch(Home) {
        val profile = mutable.value.profile?.takeIf { it.kind == "kids" } ?: return@launch
        val item = repository.kidsSurprise(profile.id)
        if (mutable.value.profile?.id == profile.id) {
            select(item)
            onReady()
        }
    }

    fun refreshHome() {
        loadHome(force = true)
    }

    fun loadHome(force: Boolean = false) {
        val profile = mutable.value.profile ?: return
        if (
            mutable.value.previewMode ||
                (!force && (homeJob?.isActive == true || mutable.value.home != null))
        )
            return
        homeJob?.cancel()
        homeJob =
            launch(Home) {
                if (mutable.value.home == null && profile.kind != "kids")
                    repository.cachedHome(profile.id)?.let { cached ->
                        if (mutable.value.profile?.id == profile.id)
                            mutable.value = mutable.value.copy(home = cached, reconnecting = true)
                    }
                try {
                    val home = repository.home(profile.id)
                    if (mutable.value.profile?.id == profile.id)
                        mutable.value = mutable.value.copy(home = home, connectionProblem = null)
                } finally {
                    if (mutable.value.profile?.id == profile.id)
                        mutable.value = mutable.value.copy(reconnecting = false)
                }
            }
    }

    fun refreshCatalog() {
        loadCatalog(force = true)
    }

    fun loadCatalog(force: Boolean = false) {
        val profile = mutable.value.profile ?: return
        if (
            mutable.value.previewMode ||
                (!force && (catalogJob?.isActive == true || mutable.value.catalog != null))
        )
            return
        catalogJob?.cancel()
        catalogJob =
            launch(Catalog) {
                val catalog = repository.catalog(profile.id)
                if (mutable.value.profile?.id == profile.id)
                    mutable.value = mutable.value.copy(catalog = catalog, connectionProblem = null)
            }
    }

    fun scanLibrary() {
        if (libraryScanJob?.isActive == true || !mutable.value.paired || mutable.value.previewMode)
            return
        libraryScanJob =
            viewModelScope.launch {
                mutable.value =
                    mutable.value.copy(
                        libraryScanning = true,
                        libraryScanMessage = "Solicitando busca ao computador…",
                    )
                try {
                    repository.scanLibrary { status ->
                        val progress =
                            if (status.state == "syncing" && status.progress > 0)
                                " (${status.progress.coerceIn(0, 99)}%)"
                            else ""
                        mutable.value =
                            mutable.value.copy(libraryScanMessage = status.message + progress)
                    }
                    mutable.value =
                        mutable.value.copy(libraryScanMessage = "Carregando catálogo atualizado…")
                    val profile = mutable.value.profile
                    if (profile != null) {
                        val catalog = repository.catalog(profile.id)
                        val home = repository.home(profile.id)
                        if (mutable.value.profile?.id == profile.id) {
                            val items =
                                catalog.movies +
                                    catalog.series +
                                    catalog.series.flatMap {
                                        it.seasons.flatMap { season -> season.episodes }
                                    }
                            mutable.value =
                                mutable.value.copy(
                                    catalog = catalog,
                                    home = home,
                                    selected =
                                        items.find {
                                            it.mediaKey == mutable.value.selected?.mediaKey
                                        },
                                    selectedRow = null,
                                    searchResults = emptyList(),
                                )
                        }
                    }
                    mutable.value =
                        mutable.value.copy(
                            libraryScanMessage =
                                "Busca concluída. Os títulos disponíveis já foram atualizados."
                        )
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    mutable.value =
                        mutable.value.copy(
                            libraryScanMessage =
                                error.message
                                    ?: "Não foi possível buscar novos títulos. Tente novamente."
                        )
                } finally {
                    mutable.value = mutable.value.copy(libraryScanning = false)
                }
            }
    }

    fun select(item: CatalogItem) {
        if (mutable.value.selected?.mediaKey != item.mediaKey) cancelPreload()
        detailsJob?.cancel()
        mutable.value = mutable.value.copy(selected = item)
        val profile = mutable.value.profile ?: return
        if (!item.summary || mutable.value.previewMode) return
        loadDetails(item, profile)
    }

    fun loadSeason(season: Int) {
        val item = mutable.value.selected ?: return
        val profile = mutable.value.profile ?: return
        if (mutable.value.previewMode || item.summary ||
            item.seasons.none { it.seasonNumber == season && !it.episodesLoaded }) return
        detailsJob?.cancel()
        loadDetails(item, profile, season)
    }

    private fun loadDetails(item: CatalogItem, profile: Profile, season: Int? = null) {
        detailsJob = launch(Catalog) {
            val details = repository.details(profile.id, item.mediaKey, season)
            val selected = mutable.value.selected
            if (mutable.value.profile?.id != profile.id || selected?.mediaKey != item.mediaKey) return@launch
            val seasons = details.seasons.map { loaded ->
                val cached = selected.seasons.find { it.seasonNumber == loaded.seasonNumber }
                if (profile.kind != "kids" && !selected.summary && !loaded.episodesLoaded && cached?.episodesLoaded == true &&
                    cached.episodes.size == loaded.episodeCount) cached else loaded
            }
            mutable.value = mutable.value.copy(selected = details.copy(seasons = seasons, searchHint = selected.searchHint))
        }
    }

    fun selectRow(row: HomeRow) {
        rowJob?.cancel()
        mutable.value = mutable.value.copy(selectedRow = row)
    }

    fun openHomeRow(row: HomeRow) {
        selectRow(row)
        if (!mutable.value.previewMode) loadHomeRow(row, 0)
    }

    fun loadMoreHomeRow() {
        val row = mutable.value.selectedRow ?: return
        val offset = row.nextOffset ?: return
        if (rowJob?.isActive != true) loadHomeRow(row, offset)
    }

    private fun loadHomeRow(row: HomeRow, offset: Int) {
        val profile = mutable.value.profile ?: return
        rowJob = launch(Home) {
            try {
                val page = repository.homeRow(profile.id, row.id, offset)
                val current = mutable.value.selectedRow
                if (mutable.value.profile?.id == profile.id && current?.id == row.id) {
                    val items = if (offset == 0) page.items else (current.items + page.items).distinctBy { it.mediaKey }
                    mutable.value = mutable.value.copy(selectedRow = page.copy(items = items))
                }
            } catch (failure: com.brasa.tv.core.network.BrasaApiException) {
                if (failure.status != 404) throw failure
            }
        }
    }

    fun refreshCacheUsage() =
        launch(Cache) {
            mutable.value = mutable.value.copy(cacheBytes = playbackCoordinator.cacheSizeBytes())
        }

    fun clearPlaybackCache() =
        launch(Cache) {
            playbackCoordinator.clearInactiveCache()
            mutable.value = mutable.value.copy(cacheBytes = playbackCoordinator.cacheSizeBytes())
            operations.message(Cache, "Cache liberado com sucesso.")
        }

    fun cancelSearch() {
        searchJob?.cancel()
        mutable.value = mutable.value.copy(searching = false)
    }

    fun search(query: String) {
        cancelSearch()
        searchQuery = query.trim()
        if (mutable.value.previewMode) {
            mutable.value = mutable.value.copy(searchResults = PreviewCatalog.search(query))
            return
        }
        mutable.value = mutable.value.copy(searchResults = emptyList(), nextSearchOffset = null, searchError = "")
        if (searchQuery.isNotBlank()) requestSearchPage(searchQuery, 0)
    }

    fun loadMoreSearch() {
        val offset = mutable.value.nextSearchOffset ?: return
        if (!mutable.value.searching) requestSearchPage(searchQuery, offset)
    }

    private fun requestSearchPage(query: String, offset: Int) {
        val profile = mutable.value.profile ?: return
        mutable.value = mutable.value.copy(searching = true, searchError = "")
        searchJob = viewModelScope.launch {
            if (offset == 0) delay(150)
            try {
                val page = repository.searchPage(profile.id, query, offset)
                ensureActive()
                val current = mutable.value
                mutable.value = current.copy(
                    searchResults = (current.searchResults + page.items).distinctBy { it.mediaKey },
                    nextSearchOffset = page.nextOffset,
                    searching = false,
                )
            } catch (failure: Exception) {
                ensureActive()
                if (failure is CancellationException) throw failure
                mutable.value = mutable.value.copy(
                    searching = false,
                    searchError = "Não foi possível buscar agora. Tente novamente.",
                )
            }
        }
    }

    fun toggleFavorite() {
        val profile = mutable.value.profile ?: return
        val mediaKey = mutable.value.selected?.mediaKey ?: return
        launch(Personalization) {
            favoriteMutex.withLock {
                if (mutable.value.profile?.id != profile.id) return@withLock
                val item =
                    mutable.value.selected?.takeIf { it.mediaKey == mediaKey } ?: return@withLock
                val next = !item.favorite
                homeJob?.cancel()
                catalogJob?.cancel()
                mutable.value = mutable.value.withFavorite(mediaKey, next)
                try {
                    if (!mutable.value.previewMode) repository.favorite(profile.id, mediaKey, next)
                } catch (failure: Exception) {
                    if (mutable.value.profile?.id == profile.id)
                        mutable.value = mutable.value.withFavorite(mediaKey, item.favorite)
                    throw failure
                }
                // Catalog membership is already updated locally; only home rows need reranking.
                if (mutable.value.profile?.id == profile.id) refreshHome()
            }
        }
    }

    fun signal(action: String, enabled: Boolean = true) =
        signalItem(mutable.value.selected, action, enabled)

    fun signalPlayback(action: String, enabled: Boolean = true) =
        signalItem(mutable.value.playbackItem, action, enabled)

    private fun signalItem(target: CatalogItem?, action: String, enabled: Boolean) =
        launch(Personalization) {
            val profile = mutable.value.profile ?: return@launch
            val item = target ?: return@launch
            if (!mutable.value.previewMode)
                repository.signal(profile.id, item.mediaKey, action, enabled)
            if (mutable.value.profile?.id != profile.id) return@launch
            val reaction =
                when {
                    !enabled && action in setOf("like", "not-for-me") -> ""
                    action in setOf("like", "not-for-me") -> action
                    else -> item.reaction
                }
            val updated =
                item.copy(
                    reaction = reaction,
                    hiddenSuggestion = if (action == "hide") enabled else item.hiddenSuggestion,
                )
            mutable.value =
                mutable.value.copy(
                    selected =
                        if (mutable.value.selected?.mediaKey == item.mediaKey) updated
                        else mutable.value.selected,
                    playbackItem =
                        if (mutable.value.playbackItem?.mediaKey == item.mediaKey) updated
                        else mutable.value.playbackItem,
                )
            operations.message(
                Personalization,
                when (action) {
                    "hide" ->
                        if (enabled) "Sugestão ocultada. Você pode desfazer nos detalhes."
                        else "Sugestão restaurada."
                    "dismiss-continue" -> "Removido de Continuar assistindo."
                    "mark-watched" -> "Marcado como assistido."
                    else -> "Preferência salva."
                },
            )
            refreshHome()
            refreshCatalog()
        }

    fun resetPersonalization() =
        launch(Personalization) {
            val profile = mutable.value.profile ?: return@launch
            if (!mutable.value.previewMode) repository.resetPersonalization(profile.id)
            operations.message(
                Personalization,
                "Personalização reiniciada. Favoritos e progresso foram preservados.",
            )
            refreshHome()
        }

    fun saveAutoplayNext(enabled: Boolean) =
        viewModelScope.launch {
            val profile = mutable.value.profile ?: return@launch
            runCatching { repository.savePreferences(profile.id, enabled) }
        }

    fun loadPlayback(item: CatalogItem, fromBeginning: Boolean = false, onReady: () -> Unit) {
        val requestStartedAt = android.os.SystemClock.elapsedRealtime()
        playbackRequestJob?.cancel()
        playbackRequestJob =
            launch(Playback) {
                metadataPrefetchJob?.cancel()
                mediaPreloadJob?.cancel()
                cancelPlaybackPreparation(cancelRequest = false)
                val requestGeneration = playbackGeneration
                mutable.value = mutable.value.beginPlayback(item, fromBeginning).copy(playbackRequestedAt = requestStartedAt)
                if (mutable.value.previewMode) {
                    mutable.value = mutable.value.copy(playback = PreviewCatalog.playback(item))
                    onReady()
                    return@launch
                }
                val profile = mutable.value.profile ?: return@launch
                if (fromBeginning)
                    repository.saveProgress(
                        profile.id,
                        item.mediaKey,
                        WatchProgress(
                            mediaType = if (item.type == "episode") "episode" else "movie",
                            mediaId = item.id,
                            seriesId = item.seriesId,
                            duration = item.progress?.duration ?: 0.0,
                        ),
                    )
                val playback =
                    repository.playback(
                        profile.id,
                        item.mediaKey,
                        forceRefresh = true,
                        positionMs = if (fromBeginning) 0 else null,
                    )
                if (
                    requestGeneration != playbackGeneration ||
                        mutable.value.profile?.id != profile.id
                )
                    return@launch
                android.util.Log.i("BRasaStartup", "Contrato ${item.mediaKey}: ${android.os.SystemClock.elapsedRealtime() - requestStartedAt}ms; modo=${playback.playbackMode}; estado=${playback.preparationStatus}")
                mutable.value = mutable.value.copy(playback = playback)
                onReady()
                if (playback.preparationStatus !in setOf("ready", "failed"))
                    pollPlayback(
                        profile.id,
                        item.mediaKey,
                        positionMs = playback.playbackOffset + playback.resumePosition,
                        waitBeforeFirst = true,
                        timeoutMessage =
                            "O servidor demorou demais para preparar esta mídia. Tente novamente.",
                    )
            }
    }

    fun fallbackPlayback(mediaKey: String) {
        if (mutable.value.previewMode || mutable.value.playback?.mediaKey != mediaKey) return
        val profile = mutable.value.profile ?: return
        playbackPreparationJob?.cancel()
        mutable.value =
            mutable.value.copy(
                playback =
                    mutable.value.playback?.copy(
                        playbackUrl = "",
                        preparationStatus = "preparing",
                        preparationProgress = 0.0,
                        playbackMode = "hls",
                        errorType = "",
                        errorMessage = "",
                    )
            )
        pollPlayback(
            profile.id,
            mediaKey,
            forceConversion = true,
            timeoutMessage = "O servidor demorou demais para preparar a versão compatível.",
        )
    }

    fun seekPlayback(mediaKey: String, positionMs: Long, forceConversion: Boolean) {
        if (mutable.value.previewMode || mutable.value.playback?.mediaKey != mediaKey) return
        val profile = mutable.value.profile ?: return
        val target = positionMs.coerceAtLeast(0)
        val convert =
            forceConversion ||
                (mutable.value.playback?.let { it.playbackMode == "hls" && !it.videoCopied } ==
                    true)
        cancelPlaybackPreparation()
        mutable.value =
            mutable.value.copy(
                playback =
                    mutable.value.playback?.copy(
                        playbackUrl = "",
                        preparationStatus = "preparing",
                        preparationProgress = 0.0,
                        playbackMode = "hls",
                        errorType = "",
                        errorMessage = "",
                    )
            )
        pollPlayback(
            profile.id,
            mediaKey,
            positionMs = target,
            forceConversion = convert,
            timeoutMessage = "O servidor demorou demais para carregar o ponto escolhido.",
        )
    }

    private fun pollPlayback(
        profileId: String,
        mediaKey: String,
        positionMs: Long? = null,
        forceConversion: Boolean = false,
        waitBeforeFirst: Boolean = false,
        timeoutMessage: String,
    ) {
        playbackPreparationJob?.cancel()
        val requestGeneration = playbackGeneration
        fun isCurrent() =
            requestGeneration == playbackGeneration &&
                mutable.value.profile?.id == profileId &&
                mutable.value.playbackItem?.mediaKey == mediaKey
        fun fail(type: String, message: String) {
            if (isCurrent())
                mutable.value =
                    mutable.value.copy(
                        playback =
                            mutable.value.playback?.copy(
                                preparationStatus = "failed",
                                errorType = type,
                                errorMessage = message,
                            )
                    )
        }
        playbackPreparationJob =
            viewModelScope.launch {
                try {
                    val finished =
                        awaitPlaybackPreparation(
                            waitBeforeFirst,
                            load = {
                                repository.playback(
                                    profileId,
                                    mediaKey,
                                    forceRefresh = true,
                                    fallbackMode = if (forceConversion) "transcode" else "",
                                    positionMs = positionMs,
                                )
                            },
                            publish = { next ->
                                if (isCurrent()) mutable.value = mutable.value.copy(playback = next)
                            },
                        )
                    if (!finished) fail("timeout", timeoutMessage)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (failure: Exception) {
                    ensureActive()
                    if (isCurrent()) {
                        fail("network", repository.problem(failure).explanation)
                        error(failure, Playback)
                    }
                }
            }
    }

    fun prefetchPlaybackMetadata(item: CatalogItem) {
        if (mutable.value.previewMode) return
        if (item.type == "series") return
        metadataPrefetchJob?.cancel()
        val profile = mutable.value.profile ?: return
        metadataPrefetchJob =
            viewModelScope.launch {
                delay(250)
                repository.prefetchPlayback(profile.id, item.mediaKey)
            }
    }

    fun preloadPlayback(item: CatalogItem) {
        if (mutable.value.previewMode) return
        if (item.type == "series") return
        mediaPreloadJob?.cancel()
        playbackCoordinator.cancelPreload()
        val profile = mutable.value.profile ?: return
        if (profile.kind == "kids") return
        preloadMediaKey = item.mediaKey
        mediaPreloadJob =
            viewModelScope.launch {
                delay(650)
                try {
                    preloadDetails(profile, item)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (failure: Exception) {
                    android.util.Log.d("BRasaPreload", "Pré-carregamento indisponível", failure)
                }
            }
    }

    private suspend fun preloadDetails(profile: Profile, item: CatalogItem) {
        val info = repository.playback(profile.id, item.mediaKey, prepare = false)
        if (preloadMediaKey != item.mediaKey || mutable.value.profile?.id != profile.id) return
        val selected = mutable.value.selected ?: return
        if (selected.mediaKey != item.mediaKey && selected.type != "series") return
        if (info.preparationStatus == "ready" && info.playbackUrl.isNotBlank() && info.playbackMode != "hls")
            playbackCoordinator.preload(repository.serverBaseUrl(), info)
    }

    fun cancelPreload() {
        mediaPreloadJob?.cancel()
        mediaPreloadJob = null
        preloadMediaKey = ""
        playbackCoordinator.cancelPreload()
    }

    fun cancelPlaybackPreparation(cancelRequest: Boolean = true) {
        if (cancelRequest) {
            playbackRequestJob?.cancel()
            playbackRequestJob = null
        }
        playbackGeneration++
        playbackPreparationJob?.cancel()
        playbackPreparationJob = null
    }

    fun saveProgress(mediaKey: String, progress: WatchProgress) {
        mutable.value = mutable.value.withPlaybackProgress(mediaKey, progress)
        if (mutable.value.previewMode) return
        val profile = mutable.value.profile ?: return
        repository.enqueueProgress(profile.id, mediaKey, progress)
    }

    fun forget(onDone: () -> Unit) =
        launch(Session) {
            libraryScanJob?.cancel()
            homeJob?.cancel()
            catalogJob?.cancel()
            searchJob?.cancel()
            cancelPlaybackPreparation()
            cancelPreload()
            playbackCoordinator.clear()
            repository.forget()
            operations.reset()
            mutable.value = BrasaUiState()
            onDone()
        }

    override fun onCleared() {
        pairingJob?.cancel()
        searchJob?.cancel()
        metadataPrefetchJob?.cancel()
        playbackRequestJob?.cancel()
        playbackPreparationJob?.cancel()
        cancelPreload()
        super.onCleared()
    }

    private fun launch(domain: OperationDomain, block: suspend () -> Unit) =
        viewModelScope.launch { operations.run(domain, { error(it, domain) }, block) }

    fun dismissConnectionProblem() {
        mutable.value = mutable.value.copy(connectionProblem = null)
    }

    fun reportConnectionProblem(problem: com.brasa.tv.core.network.ConnectionProblem) {
        mutable.value =
            mutable.value.copy(
                connectionProblem = problem,
                paired =
                    if (problem == com.brasa.tv.core.network.ConnectionProblem.REVOKED) false
                    else mutable.value.paired,
            )
    }

    private fun error(value: Throwable, domain: OperationDomain) {
        if (value is CancellationException) throw value
        if (value is com.brasa.tv.core.network.BrasaApiException && value.status == 403 &&
            (value.code == "PROFILE_SESSION_REQUIRED" || (mutable.value.profile?.kind == "kids" && value.code != "PARENTAL_LIMIT")) && !mutable.value.previewMode) {
            mutable.value = mutable.value.copy(
                requiresProfileSelection = true, home = null, catalog = null, selected = null,
                playback = null, playbackItem = null, selectedRow = null, searchResults = emptyList(),
            )
            operations.message(Session, value.message)
            return
        }
        if (
            value !is java.io.IOException ||
                (value is com.brasa.tv.core.network.BrasaApiException &&
                    value.status in setOf(400, 409, 422))
        ) {
            operations.message(domain, value.message ?: "Não foi possível concluir a operação.")
            return
        }
        val problem = repository.problem(value)
        operations.message(domain, problem.explanation)
        mutable.value =
            mutable.value.copy(
                connectionProblem = problem,
                paired =
                    if (problem == com.brasa.tv.core.network.ConnectionProblem.REVOKED) false
                    else mutable.value.paired,
            )
    }

    class Factory(
        private val repository: BrasaRepository,
        private val playbackCoordinator: PlaybackCoordinator,
    ) : ViewModelProvider.Factory {
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            @Suppress("UNCHECKED_CAST")
            return BrasaViewModel(repository, playbackCoordinator) as T
        }
    }
}
