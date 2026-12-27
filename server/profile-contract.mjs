import crypto from "node:crypto";
import { ValidationError } from "./app-errors.mjs";
import { normalizeProfileState } from "./profile-state.mjs";
import { preserveWatchTimestamp } from "./recently-watched.mjs";
import { profileRatingLimit } from "../js/utils/content-policy.js";

export function defaultUserState() {
  const now = new Date().toISOString();
  const profiles = [
    {
      id: "mario",
      name: "Mário",
      initials: "M",
      kind: "adult",
      avatar: { type: "initials", value: "M", color: "blue" },
      pinHash: "",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "isabele",
      name: "Isabele",
      initials: "I",
      kind: "adult",
      avatar: { type: "initials", value: "I", color: "purple" },
      pinHash: "",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "laura",
      name: "Laura",
      initials: "L",
      kind: "kids",
      maxContentRating: 10,
      avatar: { type: "initials", value: "L", color: "pink" },
      pinHash: "",
      createdAt: now,
      updatedAt: now,
    },
  ];
  return {
    version: 1,
    profiles,
    states: Object.fromEntries(
      profiles.map((p) => [p.id, emptyProfileState()]),
    ),
  };
}
export function emptyProfileState() {
  return {
    favorites: [],
    progress: {},
    history: [],
    completed: [],
    preferences: {},
    updatedAt: "",
  };
}
export function publicProfile(profile) {
  const { pinHash, ...safe } = profile;
  if (profile.kind !== "kids") return { ...safe, hasPin: Boolean(pinHash) };
  const { decisions, deviceIds, ...kidsPolicy } = normalizeKidsPolicy(profile.kidsPolicy, pinHash);
  return { ...safe, kidsPolicy, hasPin: Boolean(pinHash) };
}
export function publicProfiles(items) {
  return items.map(publicProfile);
}
export function validateProfile(input, forcedId = "") {
  const id = forcedId || String(input.id || "");
  if (!isValidProfileId(id))
    throw new ValidationError("Identificador de perfil inválido.");
  const name = String(input.name || "")
    .trim()
    .slice(0, 40);
  if (!name) throw new ValidationError("Informe o nome do perfil.");
  const now = new Date().toISOString(),
    kind = input.kind === "kids" ? "kids" : "adult";
  return {
    id,
    name,
    initials: String(input.initials || name[0])
      .trim()
      .slice(0, 2)
      .toUpperCase(),
    kind,
    maxContentRating:
      kind === "kids"
        ? profileRatingLimit(input.maxContentRating)
        : undefined,
    avatar: {
      type: isIllustratedAvatar(input.avatar) ? "illustrated" : "initials",
      value: isIllustratedAvatar(input.avatar) ? input.avatar.value : String(input.initials || name[0])
        .slice(0, 2)
        .toUpperCase(),
      color: String(input.avatar?.color || "blue").slice(0, 16),
    },
    pinHash: String(input.pinHash || ""),
    ...(kind === "kids" && { kidsPolicy: normalizeKidsPolicy(input.kidsPolicy, input.pinHash) }),
    createdAt: String(input.createdAt || now),
    updatedAt: now,
  };
}

function isIllustratedAvatar(avatar) {
  return avatar?.type === "illustrated" && /^(?:0[1-9]|1[0-9]|2[0-4])$/.test(avatar.value);
}

export function normalizeKidsPolicy(value = {}, legacyPin = "") {
  const source = value && typeof value === "object" ? value : {};
  return {
    variant: ["little", "explorer", "preteen", "teen"].includes(source.variant) ? source.variant : "explorer",
    approvalMode: source.approvalMode === "manual" ? "manual" : "rating",
    exitProtected: Boolean(source.exitProtected ?? legacyPin),
    resumeOnStartup: Boolean(source.resumeOnStartup),
    autoplayNext: Boolean(source.autoplayNext),
    audioLanguage: /^(?:pt-BR|pt|en|es|ja|fr|de|it)$/i.test(source.audioLanguage || "") ? source.audioLanguage : "",
    deviceIds: Array.isArray(source.deviceIds) ? [...new Set(source.deviceIds.filter(id => /^[A-Za-z0-9_-]{12,80}$/.test(id)))].slice(0, 50) : [],
    decisions: Object.fromEntries(Object.entries(source.decisions || {}).filter(([key, decision]) =>
      isValidMediaKey(key) && ["approved", "blocked", "exception"].includes(decision)).slice(0, 5000)),
    maxEpisodes: Number.isInteger(source.maxEpisodes) ? Math.min(50, Math.max(0, source.maxEpisodes)) : 0,
    minutesPerDay: Number.isInteger(source.minutesPerDay) ? Math.min(720, Math.max(0, source.minutesPerDay)) : 0,
    hours: /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(source.hours || "") ? source.hours : ""
  };
}
export function validateProfileState(input) {
  return normalizeProfileState(input, {
    validateMediaKey: isValidMediaKey,
    validateProgress,
    validateHistory,
  });
}
export function validateProgress(input, key) {
  return {
    mediaType: key.startsWith("episode:") ? "episode" : "movie",
    mediaId: String(input.mediaId || key.split(":").slice(1).join(":")),
    seriesId: String(input.seriesId || ""),
    currentTime: Number(input.currentTime || 0),
    duration: Number(input.duration || 0),
    percentage: Math.min(100, Math.max(0, Number(input.percentage || 0))),
    completed: Boolean(input.completed),
    updatedAt: preserveWatchTimestamp(input.updatedAt),
  };
}
export function validateHistory(input) {
  if (!isValidMediaKey(input.mediaKey)) throw new Error("Conteúdo inválido.");
  return {
    mediaKey: input.mediaKey,
    mediaType: input.mediaKey.startsWith("episode:") ? "episode" : "movie",
    mediaId: String(input.mediaId || ""),
    title: String(input.title || "").slice(0, 160),
    startedAt: preserveWatchTimestamp(input.startedAt),
    lastWatchedAt: preserveWatchTimestamp(input.lastWatchedAt),
    completedAt: String(input.completedAt || ""),
  };
}
export function isValidProfileId(id) {
  return /^[a-z0-9][a-z0-9-]{1,47}$/.test(id);
}
export function isValidMediaId(id) {
  return /^[a-zA-Z0-9._-]{1,120}$/.test(id);
}
export function isValidMediaKey(key) {
  return /^(movie|episode|series):[a-zA-Z0-9._-]{1,120}$/.test(key);
}
export function hashPin(pin) {
  if (!/^\d{4}$/.test(String(pin)))
    throw new Error("O PIN deve ter exatamente quatro dígitos.");
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(pin), salt, 32).toString("hex");
  return `scrypt$${salt}$${hash}`;
}
export function verifyPinHash(profile, pin) {
  const parts = String(profile.pinHash || "").split("$");
  if (parts.length !== 3 || !/^\d{4}$/.test(String(pin || ""))) return false;
  try {
    return crypto.timingSafeEqual(
      crypto.scryptSync(String(pin), parts[1], 32),
      Buffer.from(parts[2], "hex"),
    );
  } catch {
    return false;
  }
}
export function requiresAdminProfileSession(request, url) {
  if (request.method === "POST" && url.pathname === "/api/profiles")
    return true;
  const parts = url.pathname.split("/").filter(Boolean),
    resource = parts[3] || "";
  return (
    ((request.method === "PUT" || request.method === "DELETE") && !resource) ||
    (request.method === "PUT" && resource === "pin")
  );
}
