@file:androidx.media3.common.util.UnstableApi

package com.brasa.tv.core.network

import androidx.media3.datasource.okhttp.OkHttpDataSource
import com.brasa.tv.core.model.ApiEnvelope
import com.brasa.tv.core.model.ApiError
import com.brasa.tv.core.security.SecureTokenStore
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import kotlin.coroutines.resumeWithException

class BrasaHttpClient(private val tokenStore:SecureTokenStore,val json:Json=Json{ignoreUnknownKeys=true;explicitNulls=false}){
    @Volatile private var pairedOrigin:String=""
    private val client=OkHttpClient.Builder().connectTimeout(5,TimeUnit.SECONDS).readTimeout(15,TimeUnit.SECONDS).followRedirects(false).addInterceptor(HostBoundAuthInterceptor{pairedOrigin to tokenStore.load()?.deviceToken.orEmpty()}).build()
    private val probeClient = OkHttpClient.Builder().callTimeout(900, TimeUnit.MILLISECONDS)
        .followRedirects(false).retryOnConnectionFailure(false).proxy(java.net.Proxy.NO_PROXY).build()
    private val mediaClient=client.newBuilder().connectTimeout(10,TimeUnit.SECONDS).readTimeout(60,TimeUnit.SECONDS).writeTimeout(30,TimeUnit.SECONDS).callTimeout(0,TimeUnit.MILLISECONDS).retryOnConnectionFailure(true).build()
    fun artworkClient(): OkHttpClient = client.newBuilder().addInterceptor { chain ->
        val request = chain.request()
        if (!request.url.encodedPath.startsWith("/api/v1/tv/art/")) chain.proceed(request)
        else {
            val token = tokenStore.load()?.deviceToken.orEmpty()
            if (token.isBlank() || !LocalServerAddress.sameOrigin(pairedOrigin, request.url.toString()))
                throw IOException("Imagem restrita ao servidor pareado.")
            chain.proceed(request.newBuilder().header("X-BRasa-Device-Token", token).build())
        }
    }.build()
    fun bindServer(baseUrl:String){pairedOrigin=LocalServerAddress.normalize(baseUrl)}
    suspend fun <T> probe(base: String, serializer: KSerializer<T>, headers: Map<String, String>): T =
        probeClient.newCall(request(base, "/api/v1/bootstrap", "GET", null, false, headers)).consume { response ->
            if (!response.isSuccessful) throw BrasaApiException(response.code, "Servidor indisponível.")
            val text = response.peekBody(8192).string()
            json.decodeFromString(ApiEnvelope.serializer(serializer), text).data
                ?: throw IOException("Resposta vazia do BRasa.")
        }

    // Keep the cancellation hook active through the response body, including slow reads.
    private suspend fun <T> Call.consume(read: (Response) -> T): T =
        suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { cancel() }
            enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = continuation.resumeWithException(e)
                override fun onResponse(call: Call, response: Response) {
                    continuation.resumeWith(runCatching { response.use(read) })
                }
            })
        }
    suspend fun <T> get(base:String,path:String,serializer:KSerializer<T>,authenticated:Boolean=true,headers:Map<String,String> = emptyMap())=execute(base,path,"GET",null,serializer,authenticated,headers)
    suspend fun <T> post(base:String,path:String,body:String,serializer:KSerializer<T>,authenticated:Boolean=true)=execute(base,path,"POST",body,serializer,authenticated)
    suspend fun <T> put(base:String,path:String,body:String,serializer:KSerializer<T>)=execute(base,path,"PUT",body,serializer,true)
    suspend fun delete(base:String,path:String):Boolean
        = client.newCall(request(base, path, "DELETE", null, true)).consume { response ->
            if (response.code == 401) throw DeviceRevokedException()
            if (!response.isSuccessful) throw apiError(response)
            true
        }
    fun authenticatedClient():OkHttpClient=client
    suspend fun measureDownload(
        base: String,
        path: String,
        onProgress: (Long, Long) -> Unit,
    ): com.brasa.tv.core.model.NetworkTransferMeasurement {
        val started = android.os.SystemClock.elapsedRealtime()
        return client.newCall(request(base, path, "GET", null, true)).consume { response ->
            if (response.code == 401) throw DeviceRevokedException()
            if (!response.isSuccessful) throw apiError(response)
            val source = response.body.byteStream()
            var bytes = 0L
            var lastSample = started
            var sampleBytes = 0L
            val samples = mutableListOf<Double>()
            val buffer = ByteArray(32 * 1024)
            while (true) {
                val read = source.read(buffer)
                if (read < 0) break
                bytes += read
                sampleBytes += read
                val now = android.os.SystemClock.elapsedRealtime()
                if (now - lastSample >= 1000) {
                    samples += sampleBytes * 8.0 / (now - lastSample) / 1000
                    sampleBytes = 0
                    lastSample = now
                }
                onProgress(bytes, now - started)
            }
            val elapsed = android.os.SystemClock.elapsedRealtime() - started
            com.brasa.tv.core.model.NetworkTransferMeasurement(
                bytes, elapsed, samples, 0,
            )
        }
    }

    fun authenticatedMediaDataSource(baseUrl:String,background:Boolean=false):OkHttpDataSource.Factory{
        val normalized=LocalServerAddress.normalize(baseUrl)
        val token=tokenStore.load()?.deviceToken.orEmpty()
        if(pairedOrigin.isBlank()||pairedOrigin!=normalized||token.isBlank())throw IOException("Credencial de mídia indisponível para este servidor.")
        val transport = if(background) mediaClient.newBuilder().connectTimeout(1,TimeUnit.SECONDS).readTimeout(2,TimeUnit.SECONDS).callTimeout(3,TimeUnit.SECONDS).retryOnConnectionFailure(false).build() else mediaClient
        return OkHttpDataSource.Factory(transport).setDefaultRequestProperties(mapOf("X-BRasa-Device-Token" to token))
    }
    private suspend fun <T> execute(
        base: String, path: String, method: String, body: String?, serializer: KSerializer<T>,
        authenticated: Boolean, headers: Map<String, String> = emptyMap(),
    ): T = client.newCall(request(base, path, method, body, authenticated, headers)).consume { response ->
        val text = response.body.string()
        if (response.code == 401) throw DeviceRevokedException()
        if (!response.isSuccessful) throw apiError(response, text)
        val envelope = try {
            json.decodeFromString(ApiEnvelope.serializer(serializer), text)
        } catch (error: SerializationException) {
            throw BrasaApiException(response.code, "O servidor enviou dados incompatíveis. Atualize o BRasa e tente novamente.", error)
        }
        envelope.data ?: throw BrasaApiException(response.code, "Resposta vazia do BRasa.")
    }
    private fun apiError(response:Response,text:String=response.body?.string().orEmpty()):BrasaApiException{val envelope=runCatching{json.decodeFromString(ApiEnvelope.serializer(ApiError.serializer()),text)}.getOrNull();return BrasaApiException(response.code,envelope?.message?:envelope?.data?.message?:"Falha ao conectar ao BRasa.",code=envelope?.code.orEmpty())}
    private fun request(base:String,path:String,method:String,body:String?,authenticated:Boolean,headers:Map<String,String> = emptyMap()):Request{val url=LocalServerAddress.resolve(base,path);val builder=Request.Builder().url(url).header("Accept","application/json").tag(AuthRequired::class.java,AuthRequired(authenticated));headers.forEach{(name,value)->if(value.isNotBlank())builder.header(name,value.take(if(name.equals("X-BRasa-Video-Capabilities",true))4096 else 512))};return builder.method(method,body?.toRequestBody("application/json; charset=utf-8".toMediaType())).build()}
}
data class AuthRequired(val enabled:Boolean)
class HostBoundAuthInterceptor(private val credentials:()->Pair<String,String>):Interceptor{override fun intercept(chain:Interceptor.Chain):Response{val request=chain.request();if(request.tag(AuthRequired::class.java)?.enabled!=true)return chain.proceed(request);val(origin,token)=credentials();if(origin.isBlank()||token.isBlank()||!LocalServerAddress.sameOrigin(origin,request.url.toString()))throw IOException("Credencial bloqueada para host não pareado.");return chain.proceed(request.newBuilder().header("X-BRasa-Device-Token",token).build())}}
class BrasaApiException(val status:Int,override val message:String,cause:Throwable?=null,val code:String=""):IOException(message,cause)
class DeviceRevokedException:IOException("Este dispositivo foi revogado.")
