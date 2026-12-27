package com.brasa.tv.data.repository

import com.brasa.tv.core.model.DeviceSession
import com.brasa.tv.core.model.ServerInfo
import com.brasa.tv.core.network.LocalServerAddress
import com.brasa.tv.data.api.BrasaApi
import com.brasa.tv.feature.server.DiscoveredServer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.asFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.flatMapMerge
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.transform
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.bouncycastle.crypto.generators.SCrypt
import java.io.IOException
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

internal class PairedServerDiscovery(
    private val api: BrasaApi,
    private val nearby: () -> Flow<List<DiscoveredServer>>,
    private val subnet: () -> List<String>,
) {
    private val random = SecureRandom()

    @OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
    suspend fun find(saved: String, session: DeviceSession): String? = withTimeoutOrNull(14_000) {
        val savedPort = URI(saved).port.takeIf { it in 1..65535 } ?: 4173
        val announced = nearby().distinctUntilChanged().transform { servers ->
            for (server in servers) emit(server.address)
        }
        val scanned = flow {
            emitAll(subnet().asFlow().transform { ip ->
                emit("http://$ip:$savedPort")
                if (savedPort != 4173) emit("http://$ip:4173")
            })
        }
        val seen = mutableSetOf<String>()
        merge(announced, scanned).flatMapMerge(concurrency = 32) { raw ->
            val base = runCatching { LocalServerAddress.normalize(raw) }.getOrNull()
            if (base == null || base == saved || !seen.add(base)) flowOf<String?>(null)
            else flow { emit(if (probe(base, session)?.reconnect != null) base else null) }
        }.filterNotNull().firstOrNull()
    }

    suspend fun probe(base: String, session: DeviceSession): ServerInfo? {
        val nonce = ByteArray(32).also(random::nextBytes).toHex()
        val info = try {
            api.reconnectProbe(base, session.deviceId, nonce)
        } catch (error: CancellationException) {
            throw error
        } catch (_: IOException) {
            return null
        } catch (_: IllegalArgumentException) {
            return null
        }
        if (info.reconnect == null) return info
        return if (withContext(Dispatchers.Default) { verify(info, base, session, nonce) }) info
        else info.copy(reconnect = null)
    }

    private fun verify(info: ServerInfo, base: String, session: DeviceSession, nonce: String): Boolean {
        val response = info.reconnect ?: return false
        if (info.apiVersion != 1 || response.origin != base || !response.salt.matches(Regex("[a-f0-9]{48}")) ||
            !response.proof.matches(Regex("[a-f0-9]{64}"))) return false
        val verifier = SCrypt.generate(session.deviceToken.toByteArray(), response.salt.toByteArray(), 16384, 8, 1, 64)
        try {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(verifier, "HmacSHA256"))
            val expected = mac.doFinal("BRasa reconnect v1\n${session.deviceId}\n$nonce\n$base".toByteArray())
            val provided = response.proof.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
            return MessageDigest.isEqual(expected, provided)
        } finally {
            verifier.fill(0)
        }
    }

    private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }
}
