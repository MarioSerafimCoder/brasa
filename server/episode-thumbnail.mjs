import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Skip the recap/opening of normal episodes; stay inside short videos too.
export function episodeThumbnailPosition(durationSeconds, episodeNumber = 1) {
    const duration = Number(durationSeconds);
    const offset = (Math.max(1, Number(episodeNumber) || 1) % 5) * .015;
    if (!Number.isFinite(duration) || duration <= 0) return 180;
    return Math.max(0, Math.min(duration * .65, Math.max(Math.min(150, duration * .3), duration * (.18 + offset))));
}

export async function generateEpisodeThumbnail({ rootDir, episode, relativePath, ffmpegPath, ffprobePath }) {
    if (!episode.video || !ffmpegPath) return "";
    const input = path.resolve(rootDir, episode.video);
    let duration = Number(episode.durationMinutes) * 60;
    if (ffprobePath) {
        const result = await run(ffprobePath, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", input], { windowsHide: true, timeout: 30000 }).catch(() => null);
        if (Number(result?.stdout?.trim()) > 0) duration = Number(result.stdout.trim());
    }
    const output = path.resolve(rootDir, relativePath);
    const temporary = output.replace(/\.jpg$/i, `.pending-${process.pid}.jpg`);
    await fs.mkdir(path.dirname(output), { recursive: true });
    try {
        await run(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(episodeThumbnailPosition(duration, episode.episodeNumber)), "-i", input,
            "-frames:v", "1", "-vf", "fps=1,scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,thumbnail=8", "-q:v", "3", temporary], { windowsHide: true, timeout: 60000 });
        await fs.rename(temporary, output);
        return relativePath;
    } catch {
        return "";
    } finally {
        await fs.unlink(temporary).catch(() => {});
    }
}
