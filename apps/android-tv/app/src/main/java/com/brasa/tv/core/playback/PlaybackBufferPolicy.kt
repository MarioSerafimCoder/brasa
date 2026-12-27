package com.brasa.tv.core.playback

/** Keep a network cushion without filling the TV's heap with compressed 4K samples. */
object PlaybackBufferPolicy {
    data class Profile(
        val minMs: Int, val maxMs: Int, val startMs: Int, val rebufferMs: Int,
        val targetBytes: Int, val backBufferMs: Int,
    )

    fun select(mode: String, bitrate: Long, height: Int, memoryClassMb: Int, lowRam: Boolean, stability: Boolean = false): Profile {
        val budgetMb = (memoryClassMb / 4).coerceIn(16, if (lowRam) 32 else 64)
        val heavy = bitrate >= 20_000_000L || height >= 2160
        val fastDirect = mode == "direct" && bitrate in 1..6_000_000 && height in 1..1080 && !stability
        val startup = when {
            mode == "hls" -> 8_000
            heavy -> 5_000
            fastDirect -> 1_750
            else -> 3_000
        }
        return Profile(
            minMs = 45_000,
            maxMs = 120_000,
            startMs = startup,
            rebufferMs = if (heavy || mode == "hls") 12_000 else 8_000,
            targetBytes = budgetMb * 1024 * 1024,
            // Keep the bounded sample memory for upcoming video, not already viewed samples.
            backBufferMs = 0,
        )
    }
}
