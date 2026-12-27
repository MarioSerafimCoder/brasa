import { bindKidsPlayback } from "../js/services/kids-playback.js";
import { installFocusManager } from "./focus-manager.js";import { installRemoteInput } from "./remote-input.js";
const root=document.querySelector("#tvApp"),TOKEN_KEY="brasa:tv-device-token",PROFILE_KEY="brasa:tv-profile";let token=localStorage.getItem(TOKEN_KEY)||"",profileId=localStorage.getItem(PROFILE_KEY)||"",catalog=null,view="boot",activeItem=null,playingItem=null,pollTimer=null,returnFocus=null;const focus=installFocusManager(document);installRemoteInput({onBack:goBack,getPlayer:()=>document.querySelector(".tv-player video")});boot();
async function boot(){if(!token)return renderPairing();try{await api("/api/tv/session",{method:"POST"});await chooseProfile(true);}catch{token="";localStorage.removeItem(TOKEN_KEY);renderPairing("A autorização expirou. Gere um novo código.");}}
function renderPairing(message="Abra Rede e dispositivos no painel administrativo para aprovar esta TV."){view="pairing";root.innerHTML=`<section class="tv-connect"><div class="tv-logo">BRasa <span>TV</span></div><p>${esc(message)}</p><label class="tv-field">Nome deste dispositivo<input id="deviceName" value="TV da sala" maxlength="80" data-tv-focus data-focus-row="0" data-focus-column="0"></label><button class="tv-primary" id="pairButton" data-tv-focus data-focus-row="1" data-focus-column="0">Gerar código</button></section>`;document.querySelector("#pairButton").onclick=startPairing;focus.focusFirst();}
async function startPairing(){const name=document.querySelector("#deviceName").value.trim()||"TV BRasa";try{const request=await api("/api/device-pairing/start",{method:"POST",body:{name,type:"tv"},auth:false});root.innerHTML=`<section class="tv-connect"><div class="tv-logo">BRasa <span>TV</span></div><h1>Conectar ao BRasa</h1><p>Informe este código ao administrador. Ele expira em cinco minutos.</p><div class="tv-code">${esc(request.code)}</div><p id="pairStatus">Aguardando aprovação…</p><button class="tv-secondary" data-tv-focus data-focus-row="0" data-focus-column="0" id="newCode">Gerar novo código</button></section>`;document.querySelector("#newCode").onclick=()=>{clearTimeout(pollTimer);renderPairing();};focus.focusFirst();pollPairing(request.requestId);}catch(error){toast(error.message);}}
async function pollPairing(id){try{const status=await api(`/api/device-pairing/status/${encodeURIComponent(id)}`,{auth:false});if(status.status==="approved"&&status.token){token=status.token;localStorage.setItem(TOKEN_KEY,token);await api("/api/tv/session",{method:"POST"});return chooseProfile();}if(["rejected","expired"].includes(status.status))return renderPairing(status.status==="rejected"?"O administrador recusou este pareamento.":"O código expirou.");document.querySelector("#pairStatus").textContent="Aguardando aprovação…";pollTimer=setTimeout(()=>pollPairing(id),2000);}catch(error){renderPairing(error.message);}}
async function chooseProfile(restore=false){await api("/api/tv/session",{method:"POST"});const profiles=await api("/api/tv/profiles");const session=await api("/api/v1/tv/profile-session");if(restore&&session.resume&&profiles.some(p=>p.id===session.activeProfileId)){const result=await api("/api/v1/tv/profile-session",{method:"POST",body:{profileId:session.activeProfileId}});if(result.valid){profileId=session.activeProfileId;return loadHome();}}view="profiles";root.innerHTML=`<section class="tv-profiles"><div class="tv-logo">BRasa <span>TV</span></div><h1>Quem está assistindo?</h1><div class="tv-profiles__list">${profiles.map((p,i)=>`<button class="tv-profile" data-profile="${esc(p.id)}" data-tv-focus data-focus-row="0" data-focus-column="${i}"><span class="tv-profile__avatar">${p.avatar?.type==="illustrated"&&/^(0[1-9]|1[0-9]|2[0-4])$/.test(p.avatar.value)?`<img width="80" height="80" src="/assets/kids/avatars/${p.avatar.value}.svg" alt="">`:esc(p.initials)}</span><strong>${esc(p.name)}</strong><small>${p.kind==="kids"?"Perfil infantil":"Perfil adulto"}</small></button>`).join("")}</div></section>`;document.querySelectorAll("[data-profile]").forEach(b=>b.onclick=()=>selectTvProfile(b.dataset.profile));focus.focusFirst();}
let kidsRows = null;
async function loadHome() {
    const id = encodeURIComponent(profileId);
    catalog = await api(`/api/tv/catalog?profileId=${id}`);
    kidsRows = catalog.profile.kind === "kids" ? (await api(`/api/v1/tv/home?profileId=${id}`)).rows : null;
    renderHome();
}
function renderHome() {
    view = "home";
    const movies = catalog.movies || [], series = catalog.series || [];
    const continuing = [...movies, ...series.flatMap(show => show.seasons.flatMap(season => season.episodes))]
        .filter(item => item.progress?.percentage > 0 && item.progress.percentage < 95);
    const favorites = movies.filter(item => item.favorite);
    const recent = [...movies].sort((a,b) => Number(b.id) - Number(a.id)).slice(0,15);
    const child = catalog.profile.kind === "kids";
    const rows = child ? (kidsRows || []).map(row => [row.title,row.items]) :
        [["Continuar assistindo", continuing], ["Adicionados recentemente", recent], ["Filmes", movies],
        ["Séries", series], ["Favoritos", favorites], ["Coleções", catalog.collections]];
    root.innerHTML = `<div class="tv-shell"><header class="tv-topbar"><div class="tv-logo">BRasa <span>TV</span></div>
        <div><strong>${child ? "Oi, " : ""}${esc(catalog.profile.name)}</strong></div></header>
        ${rows.filter(([,items])=>items.length).map(([title,items],index)=>rowMarkup(title,items,index)).join("")}
        ${child && !rows.length ? "<p>Novas aventuras aparecem aqui quando um responsável libera títulos.</p>" : ""}</div>`;
    for (const button of root.querySelectorAll("[data-item]")) button.onclick = () =>
        button.dataset.item.startsWith("kids-group:") ? openKidsGroup(button) : openDetails(findItem(button.dataset.item));
    for (const button of root.querySelectorAll("[data-collection]")) button.onclick = () => toast(`Coleção ${button.dataset.collection}`);
    focus.focusFirst();
}
async function openKidsGroup(button) {
    try {
        const id = button.dataset.item.split(":")[1];
        const row = await api(`/api/v1/tv/kids/groups/${encodeURIComponent(id)}?profileId=${encodeURIComponent(profileId)}`);
        view = "kids-group";
        root.querySelector(".tv-shell").hidden = true;
        root.insertAdjacentHTML("beforeend", `<div class="tv-shell" id="tvKidsGroup"><button class="tv-secondary" data-group-back data-tv-focus data-focus-row="0" data-focus-column="0">Voltar</button>${rowMarkup(row.title,row.items,1)}</div>`);
        const panel = document.querySelector("#tvKidsGroup");
        const back = panel.querySelector("[data-group-back]");
        back.onclick = () => closeKidsGroup(button);
        panel.dataset.trigger = button.dataset.item;
        for (const item of panel.querySelectorAll("[data-item]")) item.onclick = () => openDetails(findItem(item.dataset.item));
        back.focus();
    } catch (error) { toast(error.message); }
}
function closeKidsGroup(trigger) {
    const panel = document.querySelector("#tvKidsGroup");
    const key = panel?.dataset.trigger;
    panel?.remove();
    root.querySelector(".tv-shell").hidden = false;
    view = "home";
    (trigger || root.querySelector(`[data-item="${CSS.escape(key || "")}"]`))?.focus();
}
function rowMarkup(title, items, row) {
    return `<section class="tv-row"><h2>${esc(title)}</h2><div class="tv-rail">${items.map((item, column) => {
        const collection = !item.mediaKey, art = item.backdrop || item.poster || item.banner;
        const visual = art ? `<img src="/${esc(art.replace(/^\//,""))}" alt="">` : `<span class="tv-card-art-fallback" aria-hidden="true">${esc(item.title?.[0] || "B")}</span>`;
        const action = collection ? `data-collection="${esc(item.id)}"` : `data-item="${esc(item.mediaKey)}"`;
        return `<button class="tv-card ${item.type === "movie" ? "is-poster" : ""}" ${action} data-tv-focus data-focus-row="${row}" data-focus-column="${column}">
            ${visual}<span>${esc(item.title)}</span>${item.progress?.percentage ? `<div class="tv-progress"><span style="width:${Math.min(100,item.progress.percentage)}%"></span></div>` : ""}
        </button>`;
    }).join("")}</div></section>`;
}
function findItem(key){for(const movie of catalog.movies)if(movie.mediaKey===key)return movie;for(const series of catalog.series){if(series.mediaKey===key)return series;for(const season of series.seasons)for(const episode of season.episodes)if(episode.mediaKey===key)return episode;}return null;}
function openDetails(item){if(!item)return;returnFocus=document.activeElement;activeItem=item;view="detail";const episodes=item.type==="series"?item.seasons.flatMap(x=>x.episodes):[],playable=item.type!=="series",episode=episodes[0];root.insertAdjacentHTML("beforeend",`<section class="tv-detail" id="tvDetail"><div class="tv-detail__hero" style="background-image:url('/${esc((item.backdrop||item.poster||"").replace(/^\//,""))}')"><div class="tv-detail__content"><span class="tv-kicker">${esc(item.type==="series"?"Série":"Filme")}</span><h1>${esc(item.title)}</h1><p>${esc([item.year,item.duration,item.contentRating,(item.genres||[]).join(" · ")].filter(Boolean).join(" · "))}</p><p>${esc(item.overview||"Sem descrição disponível.")}</p><div class="tv-actions">${playable||episode?`<button class="tv-primary" data-play="${esc((episode||item).mediaKey)}" data-tv-focus data-focus-row="0" data-focus-column="0">${(episode||item).progress?.percentage?"Continuar":"Reproduzir"}</button>`:""}${item.type==="movie"?`<button class="tv-secondary" data-favorite data-tv-focus data-focus-row="0" data-focus-column="1">${item.favorite?"Remover dos favoritos":"Favoritar"}</button>`:""}<button class="tv-secondary" data-back data-tv-focus data-focus-row="0" data-focus-column="2">Voltar</button></div>${episodes.length?`<div class="tv-episodes"><h2>Episódios</h2>${episodes.map((ep,index)=>`<button class="tv-secondary" data-episode-play="${esc(ep.mediaKey)}" data-tv-focus data-focus-row="1" data-focus-column="${index}">T${esc(ep.seasonNumber)}E${esc(ep.episodeNumber)} · ${esc(ep.title)}</button>`).join("")}</div>`:""}</div></div></section>`);document.querySelector("[data-play]")?.addEventListener("click",()=>play(findItem(document.querySelector("[data-play]").dataset.play)));document.querySelectorAll("[data-episode-play]").forEach(button=>button.onclick=()=>play(findItem(button.dataset.episodePlay)));document.querySelector("[data-favorite]")?.addEventListener("click",toggleFavorite);document.querySelector("[data-back]").onclick=closeDetails;focus.focusFirst();}
function closeDetails(){document.querySelector("#tvDetail")?.remove();view=document.querySelector("#tvKidsGroup")?"kids-group":"home";if(returnFocus?.isConnected)returnFocus.focus();else focus.focusFirst();}
async function toggleFavorite(){activeItem.favorite=!activeItem.favorite;await api(`/api/tv/profiles/${encodeURIComponent(profileId)}/favorites/${encodeURIComponent(activeItem.mediaKey)}`,{method:activeItem.favorite?"PUT":"DELETE"});document.querySelector("[data-favorite]").textContent=activeItem.favorite?"Remover dos favoritos":"Favoritar";toast(activeItem.favorite?"Adicionado aos favoritos.":"Removido dos favoritos.");}
function play(item){if(!item?.streamUrl)return toast("Conteúdo indisponível.");document.querySelector(".tv-player")?.remove();playingItem=item;view="player";const start=Number(item.progress?.currentTime||0),next=nextEpisode(item),tracks=(item.subtitles||[]).map(track=>`<track kind="subtitles" label="${esc(track.label)}" srclang="${esc(track.srclang)}" src="/${esc(track.src)}" ${track.default?"default":""}>`).join("");root.insertAdjacentHTML("beforeend",`<section class="tv-player"><div class="tv-player__actions"><button class="tv-secondary" data-player-back data-tv-focus data-focus-row="0" data-focus-column="0">Voltar</button>${next?`<button class="tv-secondary" data-next-episode data-tv-focus data-focus-row="0" data-focus-column="1">Próximo episódio</button>`:""}</div><video controls autoplay tabindex="0"><source src="${esc(item.streamUrl)}">${tracks}</video></section>`);const video=document.querySelector(".tv-player video");if(catalog.profile.kind==="kids")bindKidsPlayback(video,item.mediaKey,`/api/v1/tv/playback-history?profileId=${encodeURIComponent(profileId)}`,(route,body)=>api(route,{method:"POST",body}));video.onloadedmetadata=()=>{if(start>0&&start<video.duration-15)video.currentTime=start;};let lastSave=0;video.ontimeupdate=()=>{if(Date.now()-lastSave<5000)return;lastSave=Date.now();saveVideoProgress(item,video);};video.onended=async()=>{await saveVideoProgress(item,video,true);if(next&&(catalog.profile.kind!=="kids"||catalog.profile.kidsPolicy?.autoplayNext===true))play(next);};document.querySelector("[data-player-back]").onclick=()=>closePlayer(item,video);document.querySelector("[data-next-episode]")?.addEventListener("click",async()=>{await saveVideoProgress(item,video);play(next);});video.focus();}
function nextEpisode(item){if(item.type!=="episode"||!item.seriesId)return null;const series=catalog.series.find(value=>String(value.id)===String(item.seriesId)),episodes=series?.seasons.flatMap(season=>season.episodes)||[],index=episodes.findIndex(value=>value.mediaKey===item.mediaKey);return index>=0?episodes[index+1]||null:null;}
async function saveVideoProgress(item,video,completed=false){if(!Number.isFinite(video.duration)||video.duration<=0)return;const body={mediaId:item.id,seriesId:item.seriesId||"",currentTime:video.currentTime,duration:video.duration,percentage:Math.round(video.currentTime/video.duration*100),completed};item.progress=await api(`/api/tv/profiles/${encodeURIComponent(profileId)}/progress/${encodeURIComponent(item.mediaKey)}`,{method:"PUT",body});}
function closePlayer(item,video){saveVideoProgress(item,video).catch(()=>{});document.querySelector(".tv-player")?.remove();view="detail";focus.focusFirst();}
function goBack(){if(view==="player"){const video=document.querySelector(".tv-player video");return closePlayer(playingItem,video);}if(view==="detail")return closeDetails();if(view==="kids-group")return closeKidsGroup();if(view==="home")return requestProfileExit();}
async function requestProfileExit(){return chooseProfile();}
let selectingProfile=false;
async function selectTvProfile(id){
    if(selectingProfile)return;
    selectingProfile=true;
    const body={profileId:id};
    try{
        for(;;){
            const result=await api("/api/v1/tv/profile-session",{method:"POST",body});
            if(result.valid){profileId=id;localStorage.setItem(PROFILE_KEY,id);await loadHome();return;}
            const parental=result.challenge==="parental";
            const code=window.prompt(parental?"Digite o código parental.":"Digite o PIN do perfil.");
            if(code===null)return;
            body[parental?"parentalPin":"pin"]=code;
        }
    }catch(error){toast(error.message);}
    finally{selectingProfile=false;}
}
async function api(url,{method="GET",body,auth=true}={}){const response=await fetch(url,{method,headers:{...(body?{"Content-Type":"application/json"}:{}),...(auth&&token?{"X-BRasa-Device-Token":token}:{})},body:body?JSON.stringify(body):undefined,credentials:"same-origin"});const payload=await response.json().catch(()=>({}));if(!response.ok)throw Object.assign(new Error(payload.message||payload.data?.message||"Não foi possível conectar ao BRasa."),{status:response.status});return payload.data??payload;}
function toast(message){const box=document.querySelector("#tvToast");box.textContent=message;box.hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>box.hidden=true,3500);}function esc(value){return String(value??"").replace(/[&<>'"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[c]));}
