export function bindKidsPlayback(video, mediaKey, route, send) {
    const bytes = [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, "0")).join("");
    const id = [bytes.slice(0,8),bytes.slice(8,12),bytes.slice(12,16),bytes.slice(16,20),bytes.slice(20)].join("-");
    const started = performance.now();
    const listeners = new AbortController();
    let sequence = 0, lastSample = 0, firstFrame = true;
    let queue = Promise.resolve();
    const report = kind => {
        const event = {
            kind, sequence: ++sequence, elapsedMs: Math.round(performance.now() - started),
            positionMs: Math.max(0, Math.round(video.currentTime * 1000))
        };
        queue = queue.catch(() => {}).then(() => send(route, { id, mediaKey, events: [event] })).catch(error => {
            if (error.status === 403) {
                video.pause();
                const notice = document.createElement("p");
                notice.setAttribute("role", "status");
                notice.className = "kids-playback-notice";
                notice.textContent = error.message;
                video.parentElement?.querySelector(".kids-playback-notice")?.remove();
                video.insertAdjacentElement("beforebegin", notice);
            }
        });
    };
    const add = (name, handler) => video.addEventListener(name, handler, { signal: listeners.signal });
    add("playing", () => { report(firstFrame ? "first_frame" : "resume"); firstFrame = false; });
    add("seeking", () => report("seek"));
    add("waiting", () => report("buffer_start"));
    add("pause", () => { report("sample"); report("pause"); });
    add("ended", () => { report("sample"); report("end"); });
    add("timeupdate", () => {
        if (video.paused || video.seeking || performance.now() - lastSample < 8000) return;
        lastSample = performance.now();
        report("sample");
    });
    return () => listeners.abort();
}
