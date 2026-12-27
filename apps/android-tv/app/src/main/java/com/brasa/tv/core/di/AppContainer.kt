package com.brasa.tv.core.di

import android.content.Context
import com.brasa.tv.core.network.BrasaHttpClient
import com.brasa.tv.core.network.LocalNetworkAccessController
import com.brasa.tv.core.playback.PlaybackCache
import com.brasa.tv.core.playback.PlaybackCoordinator
import com.brasa.tv.core.playback.PlaybackCapabilityDetector
import com.brasa.tv.core.security.SecureTokenStore
import com.brasa.tv.data.api.BrasaApi
import com.brasa.tv.data.repository.BrasaRepository
import com.brasa.tv.data.storage.AppSettingsStore
import com.brasa.tv.data.storage.TvCacheStore
import com.brasa.tv.feature.server.BrasaNsdDiscovery
import com.brasa.tv.feature.update.*
import kotlinx.serialization.json.Json
import kotlinx.coroutines.flow.first

class AppContainer(val context:Context){
    val json=Json{ignoreUnknownKeys=true;explicitNulls=false;encodeDefaults=true}
    val settings=AppSettingsStore(context);val tokenStore=SecureTokenStore(context,json);val networkAccess=LocalNetworkAccessController(context);val discovery=BrasaNsdDiscovery(context)
    val http=BrasaHttpClient(tokenStore,json);val capabilityDetector=PlaybackCapabilityDetector(context);val api=BrasaApi(http,json,capabilityDetector::snapshot);val tvCache=TvCacheStore(context,json)
    val progressOutbox=com.brasa.tv.data.storage.ProgressOutbox(java.io.File(context.noBackupFilesDir,"progress/outbox.json"),json)
    val progressSync=com.brasa.tv.data.repository.ProgressSync(progressOutbox, { entry -> api.progress(entry.destination.server,entry.profileId,entry.mediaKey,entry.value); Unit })
    val repository=BrasaRepository(api,settings,tokenStore,http,tvCache,progressSync,networkAccess::isLocalNetworkAvailable,discovery::discover,networkAccess::nearbyIpv4Addresses)
    val playbackCache=PlaybackCache(context);val playback=PlaybackCoordinator(context,http,playbackCache)
    val updatePreferences=UpdatePreferences(context,json);val updateRepository=UpdateRepository(HttpUpdateApi(http),updatePreferences,{settings.values.first().serverBaseUrl});val apkValidator=ApkValidator(AndroidApkInspector(context));val packageInstaller=PackageInstallController(context)
}
