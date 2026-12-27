import { isValidMediaKey } from "./profile-contract.mjs";

const normalize = value => String(value || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const CATEGORY_RULES = [
    ["aventuras", "Aventuras", ["aventura", "adventure"]],
    ["animais", "Animais", ["animais", "animals"]],
    ["aprender", "Aprender", ["educativo", "educational"]],
    ["musica", "Música", ["musica", "music", "musical"]],
    ["fantasia", "Fantasia", ["fantasia", "fantasy"]],
    ["super-herois", "Super-heróis", ["super-herois", "superhero"]],
    ["comedia", "Comédia", ["comedia", "comedy"]],
    ["familia", "Em família", ["familia", "family"]],
    ["curtas", "Curtas", ["curta", "short"]],
    ["desenhos", "Desenhos", ["animacao", "animation"]]
];

export function normalizeKidsGroups(values) {
    if (!Array.isArray(values)) return [];
    const groups = new Map();
    for (const value of values.slice(0, 100)) {
        const id = normalize(value?.id).trim();
        const name = String(value?.name || "").trim().slice(0, 70);
        if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(id) || !name) continue;
        const kind = value.kind === "character" ? "character" : "category";
        const image = String(value.image || "").replace(/^\//, "");
        groups.set(id, {
            id, name, kind,
            image: /^assets\/(?:posters|backdrops|collections|kids)\/[\w.-]+\.(?:jpe?g|png|webp|svg)$/i.test(image) ? image : "",
            color: /^#[0-9a-f]{6}$/i.test(value.color) ? value.color : "",
            active: value.active !== false,
            order: Math.min(999, Math.max(0, Number(value.order) || 0)),
            mediaKeys: [...new Set((Array.isArray(value.mediaKeys) ? value.mediaKeys : []).filter(isValidMediaKey))].slice(0, 500),
            collectionId: String(value.collectionId || "").slice(0, 80)
        });
    }
    return [...groups.values()];
}

export function kidsGroups(catalog, configured) {
    const items = [...catalog.movies, ...catalog.series];
    const defaults = CATEGORY_RULES.map(([id, name, tags], order) => ({
        id, name, kind: "category", order: 100 + order, active: true,
        mediaKeys: items.filter(item => {
            const metadata = [...(item.genres || []), ...(item.themes || [])].map(normalize);
            return metadata.some(label => tags.includes(label)) ||
                (id === "curtas" && item.type === "movie" && item.durationMinutes > 0 && item.durationMinutes <= 25);
        }).map(item => item.mediaKey)
    }));
    const collectionGroups = catalog.collections.map(group => ({
        id: `colecao-${normalize(group.id).replace(/[^a-z0-9-]/g, "-")}`,
        name: group.title, kind: "collection", image: group.banner, order: 150, active: true,
        mediaKeys: group.items.map(item => item.mediaKey)
    }));
    const definitions = new Map([...defaults, ...collectionGroups].map(item => [item.id, item]));
    for (const item of normalizeKidsGroups(configured)) definitions.set(item.id, item);
    const usage = new Map();
    const ordered = [...definitions.values()].filter(group => group.active)
        .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "pt-BR"));
    for (const group of ordered) if (group.image) usage.set(group.image, (usage.get(group.image) || 0) + 1);
    return ordered.map(group => {
        const keys = new Set([...group.mediaKeys, ...(catalog.collections.find(item => item.id === group.collectionId)?.items || []).map(item => item.mediaKey)]);
        const matches = items.filter(item => keys.has(item.mediaKey));
        if (!matches.length) return null;
        const choices = [...new Set(matches.map(item => item.backdrop || item.poster).filter(Boolean))];
        const image = group.image || choices.sort((a, b) => (usage.get(a) || 0) - (usage.get(b) || 0))[0] || "";
        if (image && !group.image) usage.set(image, (usage.get(image) || 0) + 1);
        return { ...group, items: matches, card: {
            id: group.id, mediaKey: `kids-group:${group.id}`, type: "kids-group", title: group.name, backdrop: image, poster: image,
            color: group.color
        } };
    }).filter(Boolean);
}

export function matchKidsGroup(group, query) {
    const text = normalize(query).trim();
    if (!text) return false;
    return [group.name, group.id].some(label => normalize(label).includes(text));
}

export function arrangeKidsRows(rows, groups) {
    const has = type => rows.find(row => row.type === type || row.id === type);
    const groupRow = (type, title) => ({
        id: type, type, title, items: groups.filter(group => group.kind === type).map(group => group.card)
    });
    const sequence = [
        groupRow("character", "Personagens e universos"), has("continue"), has("favorites"),
        groupRow("category", "Categorias"), has("recent"), has("for-you"), has("movies"), has("series")
    ].filter(row => row?.items?.length);
    const seen = new Set(sequence.map(row => row.id));
    return [...sequence, ...rows.filter(row => row.items.length && !seen.has(row.id))];
}
