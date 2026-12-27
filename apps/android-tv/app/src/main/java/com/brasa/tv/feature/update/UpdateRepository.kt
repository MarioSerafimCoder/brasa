package com.brasa.tv.feature.update
import com.brasa.tv.BuildConfig
import com.brasa.tv.core.network.BrasaHttpClient
interface UpdateApi {
    suspend fun check(baseUrl: String, client: UpdateClientInfo): UpdateCheckResponse
}

class HttpUpdateApi(private val http: BrasaHttpClient) : UpdateApi {
    override suspend fun check(baseUrl: String, client: UpdateClientInfo): UpdateCheckResponse =
        http.get(
            baseUrl, "/api/v1/android-tv/update", UpdateCheckResponse.serializer(),
            headers = mapOf(
                "X-BRasa-Client" to "brasa-android-tv",
                "X-BRasa-Package-Name" to BuildConfig.APPLICATION_ID,
                "X-BRasa-Version-Code" to client.versionCode.toString(),
                "X-BRasa-Version-Name" to client.versionName,
                "X-BRasa-Client-Api" to "1",
            ),
        )
}
class UpdateRepository(
    private val api: UpdateApi,
    private val preferences: UpdateCheckCache,
    private val baseUrl: suspend () -> String,
    private val now: () -> Long = { System.currentTimeMillis() },
    private val client: UpdateClientInfo = UpdateClientInfo(BuildConfig.VERSION_CODE.toLong(), BuildConfig.VERSION_NAME),
) {
    suspend fun check(force: Boolean = false): UpdateCheckResponse {
        if (!force && preferences.lastCheckAt > 0 && now() - preferences.lastCheckAt < 24 * 60 * 60 * 1000) {
            return visible(preferences.cachedResponse ?: UpdateCheckResponse(), false)
        }
        val base = baseUrl().ifBlank { error("Servidor BRasa não configurado.") }
        val result = api.check(base, client)
        preferences.lastCheckAt = now()
        preferences.cachedResponse = result
        return visible(result, force)
    }

    fun defer(versionCode: Long) { preferences.deferredVersionCode = versionCode }

    fun markInstalled() {
        preferences.cachedResponse = null
        preferences.lastCheckAt = 0
        preferences.deferredVersionCode = 0
    }

    fun lastCheckAt() = preferences.lastCheckAt

    private fun visible(result: UpdateCheckResponse, force: Boolean): UpdateCheckResponse {
        val update = result.update
        if (!result.available || update == null || update.versionCode <= client.versionCode) return UpdateCheckResponse()
        if (!force && update.versionCode == preferences.deferredVersionCode) return UpdateCheckResponse()
        return result
    }
}
