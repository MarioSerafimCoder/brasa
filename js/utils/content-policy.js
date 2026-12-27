export const AGE_RATINGS = Object.freeze([0, 6, 10, 12, 14, 16, 18]);

// International labels are screening bands, not official Brazilian equivalents.
const INTERNATIONAL = Object.freeze({
    G: 0, "TV-G": 0, "TV-Y": 0, "TV-Y7": 10, "TV-Y7-FV": 10,
    PG: 12, "TV-PG": 12, "PG-13": 14, "TV-14": 14,
    R: 18, "NC-17": 18, "TV-MA": 18
});

export function parseContentRating(value) {
    const label = String(value ?? "").trim().normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
    if (!label || /^(?:N\/A|NR|UNRATED|NOT RATED|SEM CLASSIFICACAO|NAO CLASSIFICADO)$/.test(label))
        return { age: null, system: "unknown" };
    const brazilian = label.replace(/^(?:BR|BRA|BRASIL|CLASSIND)\s*[:\-]\s*/, "");
    if (/^(L|LIVRE|0)$/.test(brazilian)) return { age: 0, system: "br" };
    const age = /^(6|10|12|14|16|18)\s*(?:\+|ANOS?)?$/.exec(brazilian);
    if (age) return { age: Number(age[1]), system: "br" };
    const international = label.replace(/^(?:US|USA|MPAA|TVPG)\s*[:\-]\s*/, "").replace(/\s+/g, "-");
    if (Object.hasOwn(INTERNATIONAL, international)) return { age: INTERNATIONAL[international], system: "international" };
    return { age: null, system: "unknown" };
}

export function profileRatingLimit(value) {
    const number = Number(value ?? 10);
    return Number.isFinite(number) ? AGE_RATINGS.filter(age => age <= number).at(-1) ?? 0 : 0;
}

export function availableContent(item, { playable = false } = {}) {
    if (!item || item.hidden === true || (!item.video && !Array.isArray(item.seasons))) return false;
    if (item.fileStatus === "source-offline") return !playable;
    return item.playable !== false && item.fileStatus !== "missing-file";
}

export function contentDecision(item, profile, { key, ancestors = [], playable = false } = {}) {
    if (!profile || !availableContent(item, { playable })) return { allowed: false, reason: "unavailable" };
    if (profile.kind !== "kids") return { allowed: true, reason: "adult" };
    const policy = profile.kidsPolicy || {};
    const candidates = [{ key: key || `${Array.isArray(item.seasons) ? "series" : item.seriesId ? "episode" : "movie"}:${item.id}`, item }, ...ancestors];
    const decisions = candidates.map(candidate => policy.decisions?.[candidate.key]);
    if (decisions.includes("blocked") || candidates.some(candidate => candidate.item.hidden))
        return { allowed: false, reason: "blocked" };
    if (candidates.some(candidate => candidate.item.audience === "adult"))
        return { allowed: false, reason: "adult-audience" };
    const ratings = candidates.map(({ item }) => parseContentRating(item.contentRating).age).filter(age => age !== null);
    const age = ratings.length ? Math.max(...ratings) : null;
    if (decisions[0] === "exception") return { allowed: true, reason: "exception", age };
    if (age !== null && age > profileRatingLimit(profile.maxContentRating))
        return { allowed: false, reason: "age-limit", age };
    if (decisions.includes("approved") || decisions.slice(1).includes("exception"))
        return { allowed: true, reason: "approved", age };
    if (age === null) return { allowed: false, reason: "unrated", age };
    if (policy.approvalMode === "manual") return { allowed: false, reason: "review", age };
    return { allowed: true, reason: "rating", age };
}
