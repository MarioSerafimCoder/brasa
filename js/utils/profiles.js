import { loadWebCatalog } from "../services/web-catalog.js";
import { contentDecision, parseContentRating } from "./content-policy.js";
import { getActiveProfileRecord, initializeProfileService, listProfiles, switchActiveProfile } from "../services/profile-service.js";

export function getProfiles(){ return listProfiles(); }
export function getActiveProfile(){ return getActiveProfileRecord(); }
export async function setActiveProfile(profileId, credentials) {
    const result = await switchActiveProfile(profileId, credentials);
    if (result.valid) applyProfileContext(result.profile);
    return result;
}
export function isKidsProfile(profile=getActiveProfile()){ return profile?.kind==="kids"; }
export function getContentAudience(item={}){ return item.audience || (item.kids===true ? "kids" : "general"); }
export function contentRatingLevel(value) { return parseContentRating(value).age; }
export function isKidsContentRating(value,maxRating=10) { const level=contentRatingLevel(value);return level!==null&&level<=Number(maxRating??10); }
export function canAccessContent(item, profile = getActiveProfile()) {
    return !isKidsProfile(profile) || item?.parentalAuthorized === true ||
        contentDecision({ video: "catalog", ...item }, profile).allowed;
}
export function filterContentByProfile(content,profile=getActiveProfile()){ return (Array.isArray(content)?content:[]).filter((item)=>canAccessContent(item,profile)); }

export async function initializeProfiles(root = document) {
    await initializeProfileService();
    bindProfileControls(root);
    const active = getActiveProfile() || await openProfileSelector({ initial: true });
    if (active) await loadWebCatalog();
    applyProfileContext(active);
    updateProfileControls(root);
    return active;
}
export function bindProfileControls(root=document){ if(root.__brasaProfileControlsBound)return; root.__brasaProfileControlsBound=true; root.addEventListener("click",(event)=>{ const trigger=event.target.closest("[data-profile-switcher]"); if(trigger)openProfileSelector({trigger}); }); }
export function updateProfileControls(root=document){ const profile=getActiveProfile(); applyProfileContext(profile); root.querySelectorAll("[data-profile-switcher]").forEach((control)=>{ const name=control.querySelector("[data-profile-name]"),initials=control.querySelector("[data-profile-initials]"); control.dataset.profileId=profile?.id||""; control.setAttribute("aria-label",profile?`Trocar perfil, atual: ${profile.name}`:"Escolher perfil"); if(name)name.textContent=profile?.name||"Perfis"; if(initials)initials.textContent=profile?.initials||"?"; }); window.lucide?.createIcons?.(); }

export function openProfileSelector({initial=false,trigger=document.activeElement}={}){ const existing=document.querySelector(".profile-selector"); if(existing)return existing.__brasaProfilePromise; let resolvePromise; const promise=new Promise((resolve)=>{resolvePromise=resolve;}); const overlay=document.createElement("div"),profiles=getProfiles(),active=getActiveProfile(); overlay.__brasaProfilePromise=promise; overlay.className="profile-selector"; overlay.innerHTML=`<section class="profile-selector__dialog" role="dialog" aria-modal="true" aria-labelledby="profileSelectorTitle" aria-describedby="profileSelectorDescription"><p class="profile-selector__eyebrow">BRasa</p><h1 id="profileSelectorTitle">${initial?"Quem está assistindo?":"Trocar perfil"}</h1><p id="profileSelectorDescription">Escolha quem vai usar o BRasa agora.</p><div class="profile-selector__list">${profiles.map((p)=>`<button class="profile-selector__card ${p.id===active?.id?"is-active":""}" type="button" data-profile-id="${p.id}"><span class="profile-selector__avatar profile-avatar--${p.avatar?.color||"blue"}">${avatarMarkup(p)}</span><strong>${escapeHtml(p.name)}</strong><small>${p.kind==="kids"?"Perfil infantil":"Perfil adulto"}</small></button>`).join("")}</div>${isKidsProfile(active)?"":`<a class="profile-selector__manage" href="${location.pathname.includes("/pages/")?"settings.html":"pages/settings.html"}#profiles">Gerenciar perfis</a>`}${initial?"":'<button class="profile-selector__cancel" type="button" data-profile-cancel>Cancelar</button>'}</section>`;
    const dialog=overlay.querySelector("[role=dialog]"); let selecting=false; const close=(value)=>{ overlay.remove(); trigger?.focus?.(); resolvePromise(value); };
    overlay.addEventListener("click", async (event) => {
        if (event.target.closest("[data-profile-cancel]")) return close(null);
        const button = event.target.closest("[data-profile-id]");
        if (!button || selecting) return;
        selecting = true;
        const credentials = {};
        for (const card of overlay.querySelectorAll("[data-profile-id]")) card.disabled = true;
        try {
            for (;;) {
                try {
                    const result = await setActiveProfile(button.dataset.profileId, credentials);
                    if (result.valid) { close(result.profile); location.reload(); return; }
                    const field = result.challenge === "parental" ? "parentalPin" : "pin";
                    const pin = prompt(result.challenge === "parental" ? "Digite o código parental de quatro dígitos." : "Digite o PIN de quatro dígitos do perfil.");
                    if (pin === null) return;
                    credentials[field] = pin;
                } catch (error) {
                    let message = dialog.querySelector("[data-profile-error]");
                    if (!message) {
                        message = document.createElement("p");
                        message.dataset.profileError = "";
                        message.setAttribute("role", "alert");
                        dialog.append(message);
                    }
                    message.textContent = error.message;
                    return;
                }
            }
        } finally {
            selecting = false;
            for (const card of overlay.querySelectorAll("[data-profile-id]")) card.disabled = false;
            if (overlay.isConnected) button.focus();
        }
    });
    overlay.addEventListener("keydown",(event)=>{ if(event.key==="Escape"&&!initial)close(null); if(event.key==="Tab")trapFocus(event,dialog); }); document.body.appendChild(overlay); overlay.querySelector("[data-profile-id]")?.focus(); return promise; }

function applyProfileContext(profile){ const root=document.documentElement; root.dataset.profileKind=profile?.kind||""; root.dataset.profileId=profile?.id||""; }
function trapFocus(event,root){ const controls=[...root.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')];if(!controls.length)return;const first=controls[0],last=controls.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();} }

function escapeHtml(value) { return String(value ?? "").replace(/[&<>"\']/g, character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[character]); }

function avatarMarkup(profile) { return profile.avatar?.type === "illustrated" && /^(0[1-9]|1[0-9]|2[0-4])$/.test(profile.avatar.value) ? `<img width="64" height="64" src="/assets/kids/avatars/${profile.avatar.value}.svg" alt="">` : escapeHtml(profile.initials); }
