const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);

const RATINGS = [["0", "Livre"], ...[6, 10, 12, 14, 16, 18].map(age => [String(age), `${age} anos`])];
const AVATARS = ["Raposa", "Coelho", "Gato", "Urso", "Órbita", "Cometa", "Estrela", "Lua", "Pulso", "Parafuso", "Pixel", "Sinal", "Trilha", "Bússola", "Mapa", "Farol", "Broto", "Dragão", "Faísca", "Nuvem", "Sol", "Pinguim", "Cogumelo", "Gelatina"];
const REASONS = { rating: "Classificação dentro do limite", "allowed-episodes": "Episódios permitidos", approved: "Aprovado pelo responsável", exception: "Exceção explícita", blocked: "Bloqueado pelo responsável", "adult-audience": "Audiência adulta", "age-limit": "Acima da classificação do perfil", unrated: "Aguardando classificação ou aprovação", review: "Aguardando aprovação", unavailable: "Arquivo indisponível", "no-episodes": "Sem episódios permitidos" };
const option = (value, label, current) => `<option value="${esc(value)}" ${String(current) === value ? "selected" : ""}>${esc(label)}</option>`;
const select = (name, values, current) => `<select name="${name}">${values.map(([value, label]) => option(value, label, current)).join("")}</select>`;
const checked = value => value ? "checked" : "";
const endpoint = base => `/api/admin/parental${base}`;
export const avatarOptions = value => [["", "Iniciais"], ...AVATARS.map((label, i) => [String(i + 1).padStart(2, "0"), label])]
    .map(([id, label]) => option(id, label, value)).join("");

export async function renderParental(root, { api, toast }) {
    const data = await api(endpoint(""));
    root.innerHTML = `<form id="shared-code" class="panel form-grid">
            <label class="field"><span>${data.hasSharedCode ? "Trocar código parental" : "Criar código parental compartilhado"}</span>
                <input name="code" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label>
            <button class="button primary">Salvar código</button>
        </form>
        ${data.profiles.length ? `<label class="field"><span>Perfil infantil</span>${select("child", data.profiles.map(profile => [profile.id, profile.name]), data.profiles[0].id)}</label>`
            : '<p>Crie um perfil infantil em <a href="#profiles">Perfis</a> para configurar o catálogo.</p>'}
        <section id="child-settings"></section>
        <section id="child-content"></section>
        <section id="child-monitoring"></section>
        <section id="kids-groups"></section>`;
    const find = selector => root.querySelector(selector);
    const action = handler => async event => {
        event.preventDefault();
        try { await handler(event); } catch (error) { toast(error.message, true); }
    };
    find("#shared-code").onsubmit = action(async event => {
        const form = event.currentTarget;
        await api(endpoint("/code"), { method: "PUT", body: { code: new FormData(form).get("code") } });
        form.reset();
        toast("Código parental atualizado.");
    });
    const chosen = find('[name="child"]');
    if (chosen) {
        const open = () => {
            const profile = data.profiles.find(item => item.id === chosen.value);
            renderChild(find("#child-settings"), profile, data.devices, { api, toast, action });
            const refreshContent = () => renderContent(find("#child-content"), profile, { api, toast, action });
            find("#child-settings").onpolicychange = refreshContent;
            refreshContent();
            renderMonitoring(find("#child-monitoring"), profile, { api, toast, action });
        };
        chosen.onchange = open;
        open();
    }
    renderGroups(find("#kids-groups"), data.groups, { api, toast, action });
}

function renderChild(root, profile, devices, { api, toast, action }) {
    const policy = profile.kidsPolicy;
    root.innerHTML = `<h3>Perfil e reprodução</h3><form class="panel form-grid">
        <label class="field"><span>Nome</span><input name="name" required maxlength="40" value="${esc(profile.name)}"></label>
        <label class="field"><span>Avatar</span><select name="avatar">${avatarOptions(profile.avatar?.type === "illustrated" ? profile.avatar.value : "")}</select></label>
        <label class="field"><span>Faixa etária</span>${select("variant", [["little","Pequenos · até 5"],["explorer","Exploradores · 6 a 9"],["preteen","Pré-adolescentes · 10 a 12"],["teen","Adolescentes · 13 a 17"]], policy.variant)}</label>
        <label class="field"><span>Classificação máxima</span>${select("maxContentRating", RATINGS, profile.maxContentRating ?? 10)}</label>
        <label class="field"><span>Aprovação</span>${select("approvalMode", [["rating","Pela classificação"],["manual","Somente títulos aprovados"]], policy.approvalMode)}</label>
        <label class="field"><span>Áudio preferencial</span>${select("audioLanguage", [["","Automático"],["pt-BR","Português"],["en","Inglês"],["es","Espanhol"],["ja","Japonês"]], policy.audioLanguage)}</label>
        <label><input type="checkbox" name="exitProtected" ${checked(policy.exitProtected)}> Exigir código para sair</label>
        <label><input type="checkbox" name="resumeOnStartup" ${checked(policy.resumeOnStartup)}> Reabrir no Kids</label>
        <label><input type="checkbox" name="autoplayNext" ${checked(policy.autoplayNext)}> Próximo episódio automático</label>
        <label class="field"><span>Episódios por sessão (0 desativa)</span><input name="maxEpisodes" type="number" min="0" max="50" value="${policy.maxEpisodes}"></label>
        <label class="field"><span>Minutos por dia (0 desativa)</span><input name="minutesPerDay" type="number" min="0" max="720" value="${policy.minutesPerDay}"></label>
        <label class="field"><span>Horário de uso (HH:MM-HH:MM)</span><input name="hours" placeholder="08:00-20:00" value="${esc(policy.hours)}" pattern="[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9]"></label>
        ${devices.some(device => !device.revoked) ? `<fieldset class="wide"><legend>Dispositivos permitidos</legend><p>Sem seleção, vale a autorização geral do dispositivo.</p>${devices.filter(device => !device.revoked).map(device =>
            `<label><input name="deviceIds" type="checkbox" value="${esc(device.id)}" ${checked(policy.deviceIds.includes(device.id))}> ${esc(device.name)}</label>`).join(" ")}</fieldset>` : ""}
        <button class="button primary">Salvar perfil</button><button type="button" class="button" data-extend>Liberar 15 minutos</button>
    </form>`;
    root.querySelector("form").onsubmit = action(async event => {
        const form = new FormData(event.currentTarget);
        const fields = Object.fromEntries(form);
        await api(`/api/admin/profiles/${encodeURIComponent(profile.id)}`, { method: "PUT", body: {
            name: fields.name, maxContentRating: Number(fields.maxContentRating),
            avatar: fields.avatar ? { type: "illustrated", value: fields.avatar } : { type: "initials", color: profile.avatar?.color || "blue" },
            kidsPolicy: { variant: fields.variant, approvalMode: fields.approvalMode, audioLanguage: fields.audioLanguage,
                hours: fields.hours, maxEpisodes: Number(fields.maxEpisodes), minutesPerDay: Number(fields.minutesPerDay),
                exitProtected: form.has("exitProtected"), resumeOnStartup: form.has("resumeOnStartup"),
                autoplayNext: form.has("autoplayNext"), deviceIds: form.getAll("deviceIds") }
        } });
        toast("Preferências do perfil salvas.");
        root.onpolicychange?.();
    });
    root.querySelector("[data-extend]").onclick = action(async () => {
        if (!confirm("Liberar o uso por mais 15 minutos?")) return;
        await api(endpoint(`/profiles/${encodeURIComponent(profile.id)}/extend`), { method: "POST" });
        toast("Uso liberado por 15 minutos.");
    });
}

function renderContent(root, profile, { api, toast, action }) {
    const url = endpoint(`/profiles/${encodeURIComponent(profile.id)}/content`);
    root.innerHTML = `<h3>Catálogo do perfil</h3>
    <form class="panel form-grid" id="parental-filters">
        <label class="field"><span>Buscar título</span><input name="query"></label>
        <label class="field"><span>Tipo</span>${select("type", [["","Todos"],["movie","Filmes"],["series","Séries"],["episode","Episódios"]])}</label>
        <label class="field"><span>Audiência</span>${select("audience", [["","Todas"],["kids","Infantil"],["general","Geral"],["adult","Adulta"]])}</label>
        <label class="field"><span>Classificação</span>${select("rating", [["","Todas"],["unrated","Sem classificação"],...RATINGS])}</label>
        <label class="field"><span>Decisão</span>${select("decision", [["","Todas"],["pending","Em revisão"],["approved","Aprovado"],["blocked","Bloqueado"],["exception","Exceção"]])}</label>
        <label><input type="checkbox" name="metadata" value="incomplete"> Metadados incompletos</label>
        <label><input type="checkbox" name="allowed" value="1"> Prévia dos títulos disponíveis</label>
        <button class="button">Filtrar</button>
    </form><div data-results></div>`;
    const form = root.querySelector("form");
    const results = root.querySelector("[data-results]");
    const load = async (page = 1) => {
        const query = new URLSearchParams(new FormData(form));
        query.set("page", page);
        const data = await api(`${url}?${query}`);
        if (!root.isConnected) return;
        results.innerHTML = `<form>
            <p>${data.total} títulos</p>
            ${data.items.map(item => `<div class="panel parental-title">
                <label><input type="checkbox" name="keys" value="${esc(item.key)}"> <strong>${esc(item.title)}</strong></label>
                <span>${esc(item.parentTitle || ({movie:"Filme",series:"Série",episode:"Episódio"})[item.type])} · ${esc(item.rating || "Sem classificação")} · ${esc(REASONS[item.reason] || item.reason)}</span>
                <small>${esc(item.key)}</small>
                <button type="button" class="button" data-rate="${esc(item.key)}">Editar classificação</button>
            </div>`).join("")}
            ${data.items.length ? `<div class="actions">${select("decision", [["approved","Aprovar"],["blocked","Bloquear"],["exception","Liberar como exceção"],["pending","Voltar para revisão"]])}<button class="button primary">Aplicar aos selecionados</button></div>` : '<p>Nenhum título para estes filtros.</p>'}
        </form>
        <div class="actions"><button class="button" data-prev ${page <= 1 ? "disabled" : ""}>Anterior</button><button class="button" data-next ${page * 35 >= data.total ? "disabled" : ""}>Próxima</button></div>`;
        results.querySelector("form").onsubmit = action(async event => {
            const values = new FormData(event.currentTarget), keys = values.getAll("keys"), decision = values.get("decision");
            if (!keys.length) return toast("Selecione ao menos um título.", true);
            if ((keys.length > 1 || decision === "exception") && !confirm("Confirmar a decisão para os títulos selecionados?")) return;
            await api(url, { method: "PUT", body: { keys, decision, confirmed: true } });
            await load(page);
        });
        for (const button of results.querySelectorAll("[data-rate]")) button.onclick = action(async () => {
            const value = prompt("Classificação brasileira (Livre, 6, 10, 12, 14, 16 ou 18). Deixe vazio se não classificado.");
            if (value === null) return;
            await api(`/api/admin/library/${encodeURIComponent(button.dataset.rate)}/metadata`, { method: "PUT", body: { contentRating: value.trim() } });
            await load(page);
        });
        results.querySelector("[data-prev]").onclick = action(() => load(page - 1));
        results.querySelector("[data-next]").onclick = action(() => load(page + 1));
    };
    form.onsubmit = action(() => load());
    load().catch(error => toast(error.message, true));
}

function renderMonitoring(root, profile, { api, toast }) {
    api(endpoint(`/profiles/${encodeURIComponent(profile.id)}/monitoring`)).then(data => {
        root.innerHTML = `<h3>Atividade registrada</h3><p>${data.filmsCompleted} filmes concluídos · ${data.episodesWatched} episódios concluídos · ${data.daysWithRecordedProgress} dias com progresso registrado</p>
            ${data.topSeries.length ? `<h4>Séries com mais episódios vistos</h4><ul>${data.topSeries.map(([title, count]) => `<li>${esc(title)} · ${count}</li>`).join("")}</ul>` : ""}
            ${data.recent.length ? `<h4>Últimos títulos</h4><ul>${data.recent.map(item => `<li>${esc(item.series ? `${item.series} · ${item.title}` : item.title)} · ${Math.round(item.percentage || 0)}%</li>`).join("")}</ul>` : '<p>Ainda não há progresso salvo.</p>'}`;
    }).catch(error => toast(error.message, true));
}

function renderGroups(root, groups, { api, toast, action }) {
    const draw = () => {
        root.innerHTML = `<h3>Personagens, universos e categorias</h3>
            <p>Use as chaves do catálogo para associar títulos da biblioteca. A imagem deve estar nos recursos locais.</p>
            <div data-editors>${groups.map((group, index) => `<fieldset class="panel form-grid" data-group="${index}">
                <label class="field"><span>Identificador</span><input name="id" value="${esc(group.id)}"></label>
                <label class="field"><span>Nome</span><input name="name" value="${esc(group.name)}"></label>
                <label class="field"><span>Tipo</span>${select("kind", [["character","Personagem ou universo"],["category","Categoria"]], group.kind)}</label>
                <label class="field"><span>Ordem</span><input name="order" type="number" value="${group.order || 0}"></label>
                <label class="field"><span>Imagem local</span><input name="image" value="${esc(group.image)}"></label>
                <label class="field"><span>Cor (opcional)</span><input name="color" value="${esc(group.color)}"></label>
                <label class="field"><span>Identificador da coleção existente</span><input name="collectionId" value="${esc(group.collectionId)}"></label>
                <label class="field wide"><span>Chaves separadas por vírgula</span><textarea name="mediaKeys">${esc((group.mediaKeys || []).join(", "))}</textarea></label>
                <label><input name="active" type="checkbox" ${checked(group.active)}> Ativo</label>
                <button class="button" data-remove="${index}">Remover grupo</button>
            </fieldset>`).join("")}</div>
            <div class="actions"><button class="button" data-add>Novo grupo</button><button class="button primary" data-save>Salvar grupos</button></div>`;
        const read = () => [...root.querySelectorAll("[data-group]")].map(group => {
            const values = Object.fromEntries([...group.querySelectorAll("input, select, textarea")].map(input => [input.name, input.type === "checkbox" ? input.checked : input.value]));
            return { ...values, order: Number(values.order), mediaKeys: values.mediaKeys.split(",").map(key => key.trim()).filter(Boolean) };
        });
        root.querySelector("[data-add]").onclick = () => { groups = [...read(), { active: true, kind: "character", mediaKeys: [] }]; draw(); };
        for (const button of root.querySelectorAll("[data-remove]")) button.onclick = () => { groups = read().filter((_, index) => index !== Number(button.dataset.remove)); draw(); };
        root.querySelector("[data-save]").onclick = action(async () => {
            groups = await api(endpoint("/groups"), { method: "PUT", body: { groups: read() } });
            toast("Grupos atualizados.");
            draw();
        });
    };
    draw();
}
