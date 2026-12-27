package com.brasa.tv.core.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import java.net.Inet4Address

data class LocalConnectionDetails(val type:String="unknown",val frequencyMhz:Int=0,val frequencyBand:String="Não disponível")

class LocalNetworkAccessController(private val context:Context){
    fun nearbyIpv4Addresses(): List<String> {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        val network = manager.activeNetwork ?: return emptyList()
        val link = manager.getLinkProperties(network) ?: return emptyList()
        return link.linkAddresses.flatMap { local ->
            val address = local.address as? Inet4Address ?: return@flatMap emptyList()
            if (!address.isSiteLocalAddress || local.prefixLength >= 31) return@flatMap emptyList()
            val parts = address.address.map { it.toInt() and 255 }
            val size = 1 shl (32 - local.prefixLength.coerceAtLeast(24))
            val start = parts.last() / size * size
            val prefix = parts.take(3).joinToString(".")
            ((start + 1) until (start + size - 1))
                .filter { it != parts.last() }
                .sortedBy { kotlin.math.abs(it - parts.last()) }
                .map { "$prefix.$it" }
        }.distinct()
    }
    fun isLocalNetworkAvailable():Boolean { val manager=context.getSystemService(ConnectivityManager::class.java);val network=manager.activeNetwork?:return false;val caps=manager.getNetworkCapabilities(network)?:return false;return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)||caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) }
    @Suppress("DEPRECATION")
    fun connectionDetails():LocalConnectionDetails{
        val manager=context.getSystemService(ConnectivityManager::class.java);val network=manager.activeNetwork?:return LocalConnectionDetails();val caps=manager.getNetworkCapabilities(network)?:return LocalConnectionDetails()
        if(caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))return LocalConnectionDetails("ethernet",0,"Cabo Ethernet")
        if(caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR))return LocalConnectionDetails("mobile",0,"Rede móvel")
        if(!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))return LocalConnectionDetails()
        val frequency=runCatching{context.applicationContext.getSystemService(WifiManager::class.java)?.connectionInfo?.frequency?:0}.getOrDefault(0)
        val band=when(frequency){in 2400..2500->"2,4 GHz";in 4900..5900->"5 GHz";in 5925..7125->"6 GHz";else->"Wi-Fi (frequência indisponível)"}
        return LocalConnectionDetails("wifi",frequency,band)
    }
}
