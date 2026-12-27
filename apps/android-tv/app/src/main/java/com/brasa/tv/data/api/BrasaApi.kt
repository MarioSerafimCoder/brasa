package com.brasa.tv.data.api

import com.brasa.tv.core.model.*
import com.brasa.tv.core.playback.PlaybackBatch
import com.brasa.tv.core.playback.PlaybackHistoryEntry
import com.brasa.tv.core.network.BrasaHttpClient
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.net.URLEncoder

class BrasaApi(private val http:BrasaHttpClient,private val json:Json,private val capabilities:()->ClientCapabilities={ClientCapabilities()}){
    suspend fun bootstrap(base:String)=http.get(base,"/api/v1/bootstrap",ServerInfo.serializer(),false)
    suspend fun reconnectProbe(base: String, deviceId: String, nonce: String) =
        http.probe(base, ServerInfo.serializer(), mapOf("X-BRasa-Device-Id" to deviceId, "X-BRasa-Reconnect-Nonce" to nonce))
    suspend fun checkKidsLimit(base:String,profileId:String,key:String) =
        http.get(base,"/api/v1/tv/kids/limits?profileId=${enc(profileId)}&mediaKey=${enc(key)}",kotlinx.serialization.json.JsonObject.serializer())
    suspend fun kidsGroup(base:String,profileId:String,id:String)=http.get(base,"/api/v1/tv/kids/groups/${enc(id)}?profileId=${enc(profileId)}",HomeRow.serializer())
    suspend fun kidsSurprise(base:String,profileId:String)=http.get(base,"/api/v1/tv/kids/surprise?profileId=${enc(profileId)}",CatalogItem.serializer())
    suspend fun playbackHistory(base: String, profileId: String) = http.get(base, "/api/v1/tv/playback-history?profileId=${enc(profileId)}", ListSerializer(PlaybackHistoryEntry.serializer()))
    suspend fun playbackHistoryDetail(base: String, profileId: String, id: String) = http.get(base, "/api/v1/tv/playback-history/${enc(id)}?profileId=${enc(profileId)}", PlaybackHistoryEntry.serializer())
    suspend fun sendPlaybackEvents(base: String, profileId: String, batch: PlaybackBatch) = http.post(base, "/api/v1/tv/playback-history?profileId=${enc(profileId)}", json.encodeToString(PlaybackBatch.serializer(), batch), kotlinx.serialization.json.JsonObject.serializer())
    suspend fun startPairing(base:String,name:String)=http.post(base,"/api/device-pairing/start",json.encodeToString(kotlinx.serialization.json.JsonObject.serializer(),buildJsonObject{put("name",name);put("type","tv")}),PairingRequest.serializer(),false)
    suspend fun pairingStatus(base:String,id:String)=http.get(base,"/api/device-pairing/status/${enc(id)}",PairingStatus.serializer(),false)
    suspend fun profileSession(base:String)=http.get(base,"/api/v1/tv/profile-session",ProfileSessionStatus.serializer())
    suspend fun authorizeProfile(base:String,profileId:String,parentalPin:String,pin:String)=http.post(base,"/api/v1/tv/profile-session",
        json.encodeToString(kotlinx.serialization.json.JsonObject.serializer(),buildJsonObject{
            put("profileId",profileId)
            if(parentalPin.isNotEmpty()) put("parentalPin",parentalPin)
            if(pin.isNotEmpty()) put("pin",pin)
        }),ProfileAuthorization.serializer())
    suspend fun profiles(base:String)=http.get(base,"/api/tv/profiles",ListSerializer(Profile.serializer()))
    suspend fun catalog(base:String,profileId:String)=http.get(base,"/api/tv/catalog?profileId=${enc(profileId)}&compact=1",CatalogResponse.serializer())
    suspend fun scanLibrary(base:String)=http.post(base,"/api/v1/tv/library/scan","{}",LibraryScanStatus.serializer())
    suspend fun libraryScanStatus(base:String)=http.get(base,"/api/v1/tv/library/scan",LibraryScanStatus.serializer())
    suspend fun home(base:String,profileId:String)=http.get(base,"/api/v1/tv/home?profileId=${enc(profileId)}&compact=1",HomeResponse.serializer())
    suspend fun homeRow(base: String, profileId: String, id: String, offset: Int) =
        http.get(base, "/api/v1/tv/home/rows/" + enc(id) + "?profileId=" + enc(profileId) + "&offset=" + offset, HomeRow.serializer())
    suspend fun details(base: String, profileId: String, key: String, season: Int? = null): CatalogItem {
        val filter = season?.let { "&season=" + it }.orEmpty()
        return http.get(
            base, "/api/v1/tv/details/" + enc(key) + "?profileId=" + enc(profileId) + "&paged=1" + filter,
            CatalogItem.serializer(),
        )
    }
    suspend fun search(base:String,profileId:String,query:String)=http.get(base,"/api/v1/tv/search?profileId=${enc(profileId)}&q=${enc(query)}",ListSerializer(CatalogItem.serializer()))
    suspend fun searchPage(base: String, profileId: String, query: String, offset: Int) =
        http.get(base, "/api/v1/tv/search-page?profileId=${enc(profileId)}&q=${enc(query)}&offset=$offset&compact=1", SearchPage.serializer())
    suspend fun playback(base:String,profileId:String,mediaKey:String,fallbackMode:String="",prepare:Boolean=true,positionMs:Long?=null,stability:Boolean=false):PlaybackInfo{val value=capabilities();val supported=com.brasa.tv.core.playback.PlaybackExtrasPolicy.stabilityCapabilities(value.playback,stability);val headers=mapOf("X-BRasa-Playback-Containers" to supported.containers.joinToString(","),"X-BRasa-Video-Codecs" to supported.videoCodecs.joinToString(","),"X-BRasa-Audio-Codecs" to supported.audioCodecs.joinToString(","),"X-BRasa-Hdr-Types" to supported.hdrTypes.joinToString(","),"X-BRasa-Video-Capabilities" to json.encodeToString(ListSerializer(com.brasa.tv.core.model.VideoCodecCapability.serializer()),supported.videoCapabilities),"X-BRasa-Max-Video-Width" to (supported.maxWidth.takeIf{it>0}?:value.screen.width).toString(),"X-BRasa-Max-Video-Height" to (supported.maxHeight.takeIf{it>0}?:value.screen.height).toString());val fallback=if(fallbackMode.isBlank())"" else "&fallback=${enc(fallbackMode)}";val preparation=if(prepare)"" else "&prepare=0";val position=positionMs?.let{"&positionMs=$it"}.orEmpty();return http.get(base,"/api/v1/tv/playback/${enc(mediaKey)}?profileId=${enc(profileId)}$fallback$preparation$position",PlaybackInfo.serializer(),headers=headers)}
    suspend fun saveIntro(base: String, profileId: String, mediaKey: String, edit: IntroEdit) =
        http.put(base, "/api/v1/tv/intro/${enc(mediaKey)}?profileId=${enc(profileId)}",
            json.encodeToString(IntroEdit.serializer(), edit), IntroEditResult.serializer())
    suspend fun progress(base:String,profileId:String,mediaKey:String,value:WatchProgress)=http.put(base,"/api/tv/profiles/${enc(profileId)}/progress/${enc(mediaKey)}",json.encodeToString(WatchProgress.serializer(),value),WatchProgress.serializer())
    suspend fun favorite(base:String,profileId:String,mediaKey:String,enabled:Boolean)=if(enabled)http.put(base,"/api/tv/profiles/${enc(profileId)}/favorites/${enc(mediaKey)}","{}",FavoriteResult.serializer())else http.delete(base,"/api/tv/profiles/${enc(profileId)}/favorites/${enc(mediaKey)}")
    suspend fun signal(base:String,profileId:String,mediaKey:String,action:String,enabled:Boolean)=if(enabled)http.put(base,"/api/v1/tv/profiles/${enc(profileId)}/actions/${enc(action)}/${enc(mediaKey)}","{}",ActionResult.serializer())else http.delete(base,"/api/v1/tv/profiles/${enc(profileId)}/actions/${enc(action)}/${enc(mediaKey)}")
    suspend fun preferences(base:String,profileId:String,autoplayNext:Boolean)=http.put(base,"/api/v1/tv/profiles/${enc(profileId)}/preferences",json.encodeToString(ProfilePreferences.serializer(),ProfilePreferences(autoplayNext)),ProfilePreferences.serializer())
    suspend fun resetPersonalization(base:String,profileId:String)=http.delete(base,"/api/v1/tv/profiles/${enc(profileId)}/personalization")
    suspend fun verifyPin(base:String,profileId:String,pin:String)=http.post(base,"/api/tv/profiles/${enc(profileId)}/verify-pin",json.encodeToString(kotlinx.serialization.json.JsonObject.serializer(),buildJsonObject{put("pin",pin)}),PinResult.serializer())
    suspend fun networkStatus(base:String)=http.get(base,"/api/v1/network/status",NetworkStatusResponse.serializer())
    suspend fun startNetworkTest(base:String,profile:String,durationSeconds:Int=60)=http.post(base,"/api/v1/network/test",json.encodeToString(kotlinx.serialization.json.JsonObject.serializer(),buildJsonObject{put("profile",profile);put("durationSeconds",durationSeconds)}),NetworkTestSession.serializer())
    suspend fun networkTestStatus(base:String,id:String)=http.get(base,"/api/v1/network/test/${enc(id)}",NetworkTestSession.serializer())
    suspend fun cancelNetworkTest(base:String,id:String)=http.post(base,"/api/v1/network/test/${enc(id)}/cancel","{}",NetworkTestSession.serializer())
    suspend fun measureNetworkTest(base:String,path:String,onProgress:(Long,Long)->Unit)=http.measureDownload(base,path,onProgress)
    private fun enc(value:String)=URLEncoder.encode(value,Charsets.UTF_8.name())
}
@kotlinx.serialization.Serializable data class FavoriteResult(val favorite:Boolean=false)
@kotlinx.serialization.Serializable data class PinResult(val valid:Boolean=false)
