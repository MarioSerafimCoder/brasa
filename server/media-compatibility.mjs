export function decideMediaStrategy(probe,settings={}){if(probe?.error||!probe?.video||!Number.isFinite(probe.duration)||probe.duration<=0)return decision("corrupted","O arquivo não possui vídeo válido.","none","none");const container=String(probe.container||"").toLowerCase(),v=String(probe.video.codec||"").toLowerCase(),a=String(probe.audioTracks?.[0]?.codec||"").toLowerCase(),depth=Number(probe.video.bitDepth||8);const h264=["h264","avc1"].includes(v)&&depth<=8;const mp4=/mp4|mov/.test(container),webm=/webm/.test(container),audioMp4=["aac","mp3"].includes(a)||!a,webAudio=["opus","vorbis"].includes(a)||!a;if(mp4&&h264&&audioMp4)return decision("direct-play","MP4 com H.264 e áudio compatível.","copy","copy");if(webm&&["vp8","vp9","av1"].includes(v)&&webAudio)return {...decision("direct-play","WebM com codecs compatíveis.","copy","copy"),outputContainer:"webm"};if(h264&&audioMp4)return decision("remux","Codecs compatíveis em contêiner não ideal.","copy","copy");if(h264)return decision("audio-transcode",`Vídeo H.264 compatível, mas áudio ${a||"desconhecido"} requer AAC.`,"copy","aac");if(["hevc","h265","mpeg2video","vc1","mpeg4","vp8","vp9","av1"].includes(v)||depth>8)return decision("video-transcode",`Vídeo ${v||"desconhecido"} requer H.264 8-bit para compatibilidade ampla.`,selectEncoder(settings),"aac");return decision("unsupported",`Codec de vídeo ${v||"desconhecido"} não suportado.`,"none","none");}
export function isProbeStillValid(item,stat){return item?.fingerprint?.size===stat.size&&item?.fingerprint?.mtimeMs===Math.round(stat.mtimeMs);}

export const TV_PREPARATION_REVISION = 1;

export function isPlayableProbe(item, stat) {
    return Number(item?.probe?.schemaVersion) >= 3 && isProbeStillValid(item, stat);
}

export function isCurrentProbe(item, stat) {
    return isPlayableProbe(item, stat) && Array.isArray(item.probe.chapterMarkers);
}

// A TV-safe copy targets the same network budget as the versions prepared for
// Harry Potter. Leave compatible low bitrate streams at their original quality.
export function decideAutomaticTvPreparation(probe, settings = {}) {
    const original = decideMediaStrategy(probe, settings);
    if (["corrupted", "unsupported"].includes(original.strategy)) return original;

    const video = probe.video;
    const bitrate = Number(probe.bitrate) || Number(probe.size) * 8 / probe.duration;
    const needsSmallerVideo = bitrate > 6_000_000 || video.width > 1920 || video.height > 1080 ||
        video.frameRate > 30 || video.hdr || video.dolbyVision ||
        !["h264", "avc1"].includes(video.codec) || Number(video.bitDepth || 8) > 8 ||
        (video.pixelFormat && !["yuv420p", "yuvj420p"].includes(video.pixelFormat));
    if (needsSmallerVideo) {
        return {
            ...decision("video-transcode", "Vídeo preparado para reduzir o consumo de rede e melhorar a compatibilidade com a TV.", selectEncoder(settings), "aac"),
            tvOptimized: true,
            hdr: Boolean(video.hdr || video.dolbyVision)
        };
    }

    const incompatibleAudio = (probe.audioTracks || []).some((track) => !["aac", "mp3"].includes(track.codec));
    if (incompatibleAudio) return { ...decision("audio-transcode", "Faixas de áudio convertidas para AAC.", "copy", "aac"), tvOptimized: true };
    if (original.strategy === "remux") return { ...original, tvOptimized: true };
    return original;
}
function decision(strategy,reason,videoAction,audioAction){return {strategy,reason,outputContainer:"mp4",videoAction,audioAction,subtitleAction:"extract",hardwareAcceleration:videoAction.includes("_")?videoAction:"none"};}
function selectEncoder(settings){const mode=settings.acceleration||"auto",hw=settings.hardwareAcceleration||{};if((mode==="auto"||mode==="nvidia")&&hw.nvenc)return "h264_nvenc";if((mode==="auto"||mode==="intel")&&hw.qsv)return "h264_qsv";if((mode==="auto"||mode==="amd")&&hw.amf)return "h264_amf";return "libx264";}
