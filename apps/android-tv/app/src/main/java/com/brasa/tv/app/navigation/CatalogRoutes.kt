package com.brasa.tv.app.navigation

import androidx.compose.runtime.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import com.brasa.tv.core.model.playableItem
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.*
import com.brasa.tv.app.BrasaUiState
import com.brasa.tv.app.BrasaViewModel
import com.brasa.tv.core.di.AppContainer
import com.brasa.tv.feature.home.CatalogScreen
import com.brasa.tv.feature.home.HomeScreen
import com.brasa.tv.feature.library.CollectionsScreen
import com.brasa.tv.feature.library.LibraryScreen
import com.brasa.tv.feature.profiles.*
import com.brasa.tv.feature.search.SearchScreen
import com.brasa.tv.feature.update.*

internal fun NavGraphBuilder.catalogRoutes(
    nav: NavHostController,
    vm: BrasaViewModel,
    stateRef: State<BrasaUiState>,
    container: AppContainer,
    updateVm: UpdateViewModel,
    updateStateRef: State<UpdateUiState>,
) {
    fun openCatalogItem(item: com.brasa.tv.core.model.CatalogItem) {
        if (item.type == "kids-group") vm.openKidsGroup(item) { nav.navigate(Routes.Catalog) }
        else {
            vm.select(item)
            nav.navigate(Routes.Details)
        }
    }
    composable(Routes.Home) {
        val state by stateRef
        val updateState by updateStateRef
        LaunchedEffect(state.profile?.id) {
            if (!state.previewMode && state.profile != null) {
                vm.loadHome()
                if (updateState === UpdateUiState.Idle) updateVm.check(false)
            }
        }
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        LaunchedEffect(lifecycle, state.profile?.id, state.previewMode) {
            if (state.profile == null || state.previewMode) return@LaunchedEffect
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (true) {
                    delay(90_000)
                    vm.refreshHome()
                }
            }
        }
        LaunchedEffect(updateState) {
            if (
                !state.previewMode &&
                    updateState is UpdateUiState.Available &&
                    nav.currentDestination?.route == Routes.Home
            )
                nav.navigate(Routes.Update)
        }
        HomeScreen(
            state,
            onItem = ::openCatalogItem,
            onPlay = { item -> vm.loadPlayback(item) { nav.navigate(Routes.Player) } },
            onPrefetch = vm::prefetchPlaybackMetadata,
            onSearch = { nav.navigate(Routes.Search) },
            onMovies = { nav.navigate(Routes.Movies) },
            onSeries = { nav.navigate(Routes.Series) },
            onCollections = { nav.navigate(Routes.Collections) },
            onMyList = { nav.navigate(Routes.MyList) },
            onProfiles = { if (!state.previewMode) nav.navigate(Routes.Profiles) },
            onSettings = { if (!state.previewMode && state.profile?.kind != "kids") nav.navigate(Routes.Settings) },
            onSeeMore = {
                vm.openHomeRow(it)
                nav.navigate(Routes.Catalog)
            },
            onRefresh = vm::refreshHome,
            onSurprise = { vm.kidsSurprise { nav.navigate(Routes.Details) } },
        )
    }
    composable(Routes.Catalog) {
        val state by stateRef
        CatalogScreen(
            state,
            onLoadMore = vm::loadMoreHomeRow,
            onItem = {
                if (state.selectedRow?.type == "new-episodes") {
                    vm.loadPlayback(it.playableItem()) { nav.navigate(Routes.Player) }
                } else {
                    vm.select(it)
                    nav.navigate(Routes.Details)
                }
            },
            onBack = { nav.popBackStack() },
        )
    }
    composable(Routes.Movies) {
        val state by stateRef
        LaunchedEffect(state.profile?.id) { vm.loadCatalog() }
        LibraryScreen(
            state,
            "movie",
            onItem = ::openCatalogItem,
            onHome = { nav.navigate(Routes.Home) { popUpTo(Routes.Home) } },
            onMovies = {},
            onSeries = { nav.navigate(Routes.Series) },
            onCollections = { nav.navigate(Routes.Collections) },
            onSearch = { nav.navigate(Routes.Search) },
            onProfiles = { nav.navigate(Routes.Profiles) },
            onSettings = { if (state.profile?.kind != "kids") nav.navigate(Routes.Settings) },
            onMyList = { nav.navigate(Routes.MyList) },
            onRefresh = vm::refreshCatalog,
        )
    }
    composable(Routes.Series) {
        val state by stateRef
        LaunchedEffect(state.profile?.id) { vm.loadCatalog() }
        LibraryScreen(
            state,
            "series",
            onItem = ::openCatalogItem,
            onHome = { nav.navigate(Routes.Home) { popUpTo(Routes.Home) } },
            onMovies = { nav.navigate(Routes.Movies) },
            onSeries = {},
            onCollections = { nav.navigate(Routes.Collections) },
            onSearch = { nav.navigate(Routes.Search) },
            onProfiles = { nav.navigate(Routes.Profiles) },
            onSettings = { if (state.profile?.kind != "kids") nav.navigate(Routes.Settings) },
            onMyList = { nav.navigate(Routes.MyList) },
            onRefresh = vm::refreshCatalog,
        )
    }
    composable(Routes.MyList) {
        val state by stateRef
        LaunchedEffect(state.profile?.id) { vm.loadCatalog() }
        LibraryScreen(
            state,
            "favorites",
            onItem = ::openCatalogItem,
            onHome = { nav.navigate(Routes.Home) { popUpTo(Routes.Home) } },
            onMovies = { nav.navigate(Routes.Movies) },
            onSeries = { nav.navigate(Routes.Series) },
            onCollections = { nav.navigate(Routes.Collections) },
            onSearch = { nav.navigate(Routes.Search) },
            onProfiles = { nav.navigate(Routes.Profiles) },
            onSettings = { if (state.profile?.kind != "kids") nav.navigate(Routes.Settings) },
            onMyList = {},
            onRefresh = vm::refreshCatalog,
        )
    }
    composable(Routes.Collections) {
        val state by stateRef
        LaunchedEffect(state.profile?.id) { vm.loadCatalog() }
        CollectionsScreen(
            state,
            onItem = ::openCatalogItem,
            onHome = { nav.navigate(Routes.Home) { popUpTo(Routes.Home) } },
            onMovies = { nav.navigate(Routes.Movies) },
            onSeries = { nav.navigate(Routes.Series) },
            onSearch = { nav.navigate(Routes.Search) },
            onProfiles = { nav.navigate(Routes.Profiles) },
            onSettings = { if (state.profile?.kind != "kids") nav.navigate(Routes.Settings) },
            onMyList = { nav.navigate(Routes.MyList) },
            onRefresh = vm::refreshCatalog,
        )
    }
    composable(Routes.Search) {
        val state by stateRef
        DisposableEffect(Unit) { onDispose { vm.cancelSearch() } }
        SearchScreen(
            state,
            container.settings,
            onProfiles = { nav.navigate(Routes.Profiles) },
            onSettings = { if (state.profile?.kind != "kids") nav.navigate(Routes.Settings) },
            onSearch = vm::search,
            onLoadMore = vm::loadMoreSearch,
            onItem = ::openCatalogItem,
            onMovies = { nav.navigate(Routes.Movies) },
            onSeries = { nav.navigate(Routes.Series) },
            onCollections = { nav.navigate(Routes.Collections) },
            onMyList = { nav.navigate(Routes.MyList) },
            onRefresh = vm::refreshCatalog,
            onBack = { nav.popBackStack() },
            onHome = {
                nav.navigate(Routes.Home) {
                    popUpTo(Routes.Home)
                    launchSingleTop = true
                }
            },
        )
    }
}
