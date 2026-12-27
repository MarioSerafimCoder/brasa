import { NotFoundError, ValidationError } from "./app-errors.mjs";

export function createAdminController({ auth, logs, services, parental, readBody, send, syncCoordinator, libraryHealth, mediaQueue, mediaStore, deviceAdmin, getPort, getHost }) {
    return async function handle(request, response, url) {
        const method = request.method, path = decodeURIComponent(url.pathname), decodedPath = path, write = ["POST", "PUT", "PATCH", "DELETE"].includes(method), identity = request.socket?.remoteAddress || "local";
        if (path === "/api/admin/status" && method === "GET") return success(response, await auth.status(request));
        if (path === "/api/admin/setup" && method === "POST") { const body = await readBody(request), session = await auth.setup(body.password, body.confirmation); response.setHeader("Set-Cookie", session.cookie); await logs.add({ category: "auth", action: "admin-setup", message: "Administrador configurado." }); return success(response, { authenticated: true, csrf: session.csrf }, 201); }
        if (path === "/api/admin/login" && method === "POST") { const body = await readBody(request); try { const session = await auth.login(body.password, identity); response.setHeader("Set-Cookie", session.cookie); await logs.add({ category: "auth", action: "login", message: "Login administrativo realizado." }); return success(response, { authenticated: true, csrf: session.csrf }); } catch (error) { await logs.add({ category: "auth", level: "warning", action: "login-failed", message: "Tentativa de login administrativo recusada." }); throw error; } }
        const session = auth.requireSession(request, { csrf: write });
        if (path === "/api/admin/csrf" && method === "GET") return success(response, { csrf: session.csrf });
        if (path === "/api/admin/logout" && method === "POST") { const result = auth.logout(request); response.setHeader("Set-Cookie", result.cookie); await logs.add({ category: "auth", action: "logout", message: "Sessão administrativa encerrada." }); return success(response, { authenticated: false }); }
        if (path === "/api/admin/change-password" && method === "POST") { const body = await readBody(request), result = await auth.changePassword(request, body.currentPassword, body.password, body.confirmation); response.setHeader("Set-Cookie", result.cookie); await logs.add({ category: "auth", action: "password-changed", message: "Senha administrativa alterada; sessões invalidadas." }); return success(response, { authenticated: false }); }
        if (path === "/api/admin/dashboard" && method === "GET") return success(response, await services.dashboard());
        if (path === "/api/admin/library" && method === "GET") return success(response, await services.library(Object.fromEntries(url.searchParams)));
        if (path === "/api/admin/library/sync" && method === "POST") { syncCoordinator.requestSync("admin"); await logs.add({ category: "sync", action: "sync-requested", message: "Sincronização solicitada pelo painel." }); return success(response, syncCoordinator.getStatus(), 202); }
        if (path.startsWith("/api/admin/library/audit/") && method === "POST") { const type = path.split("/").at(-1); if (type === "cancel") return success(response, { cancelled: libraryHealth.cancel() }); if (!["quick", "full"].includes(type)) throw new ValidationError("Tipo de auditoria inválido."); const operation = await libraryHealth.audit(type); await logs.add({ category: "library", action: `audit-${type}`, message: "Auditoria iniciada." }); return success(response, operation, 202); }
        const libraryMatch = decodedPath.match(/^\/api\/admin\/library\/(movie|series|episode):([^/]+)(?:\/(.+))?$/);
        if (libraryMatch) { const mediaKey = `${libraryMatch[1]}:${decodeURIComponent(libraryMatch[2])}`, action = libraryMatch[3] || ""; if (action === "markers") {
            if (method === "GET") return success(response, await services.playbackMarkers(mediaKey));
            if (method === "PUT" || method === "DELETE") {
                const markers = method === "DELETE" ? null : (await readBody(request)).markers;
                if (method === "PUT" && !Array.isArray(markers)) throw new ValidationError("Informe as marcações.");
                const result = await services.playbackMarkers(mediaKey, markers);
                await logs.add({ category: "library", action: "playback-markers-updated", message: `Marcações atualizadas para ${mediaKey}.` });
                return success(response, result);
            }
        }
        if (method === "GET" && !action) return success(response, await services.detail(mediaKey)); if (method === "PUT" && ["metadata", "audience"].includes(action)) { const body = await readBody(request), item = await services.updateMetadata(mediaKey, action === "audience" ? { audience: body.audience, contentRating: body.contentRating } : body); await logs.add({ category: "library", action: "metadata-updated", message: `Metadados atualizados para ${mediaKey}.`, details: { mediaKey, fields: Object.keys(body) } }); return success(response, item); } if (method === "POST" && action === "relocate") { const body = await readBody(request); return success(response, await services.profiles.relocate(mediaKey, body.candidateId)); } }
        if (path === "/api/admin/issues" && method === "GET") return success(response, await services.issues(Object.fromEntries(url.searchParams)));
        const issueMatch = path.match(/^\/api\/admin\/issues\/([a-z0-9-]+)\/(retry|ignore|restore|resolve)$/); if (issueMatch && method === "POST") { const [, id, action] = issueMatch, result = action === "retry" ? await libraryHealth.retry(id) : await libraryHealth.setIssue(id, action); await logs.add({ category: "library", action: `issue-${action}`, message: `Ação aplicada ao problema ${id}.` }); return success(response, result); }
        if (path === "/api/admin/media" && method === "GET") return success(response, await services.media());
        const mediaMatch = path.match(/^\/api\/admin\/media\/(movie|episode):([^/]+)\/(analyze|prepare|retry|cancel|prepared)$/); if (mediaMatch) { const key = `${mediaMatch[1]}:${decodeURIComponent(mediaMatch[2])}`, action = mediaMatch[3]; let result; if (method === "DELETE" && action === "prepared") result = await mediaQueue.removePrepared(key); else if (method === "POST" && action === "cancel") result = { cancelled: mediaQueue.cancel(key) }; else if (method === "POST" && action === "analyze") result = await mediaQueue.analyze(key); else if (method === "POST" && ["prepare", "retry"].includes(action)) result = await mediaQueue[action](key); else throw new NotFoundError("Ação de mídia não encontrada."); await logs.add({ category: "media", action, message: `Ação ${action} aplicada a ${key}.` }); return success(response, result, action === "cancel" ? 200 : 202); }
        if (path === "/api/admin/settings" && method === "GET") return success(response, await services.getSettings());
        if (path === "/api/admin/settings" && method === "PUT") { const settings = await services.setSettings(await readBody(request)); await logs.add({ category: "settings", action: "settings-updated", message: "Configurações administrativas atualizadas." }); return success(response, settings); }
        if (path === "/api/admin/media-tools" && method === "GET") return success(response, await services.tools(false));
        if (path === "/api/admin/media-tools/retest" && method === "POST") { const tools = await services.tools(true); await logs.add({ category: "media", action: "media-tools-retest", message: `Diagnóstico FFmpeg refeito; encoder selecionado: ${tools.selectedEncoder}.` }); return success(response, tools); }
        if (path === "/api/admin/network" && method === "GET") return success(response, await deviceAdmin.network(getPort()));
        if (path === "/api/admin/network" && method === "PUT") { const value = await deviceAdmin.updateNetwork(await readBody(request), getPort(), getHost()); await logs.add({ category: "network", action: "network-settings-updated", message: `Acesso LAN ${value.lanAccessEnabled ? "ativado" : "desativado"}; reinicialização ${value.restartRequired ? "necessária" : "dispensada"}.` }); return success(response, value); }
        if (path === "/api/admin/devices" && method === "GET") return success(response, { devices: await deviceAdmin.devices(), pairings: await deviceAdmin.pairings() });
        if(path==="/api/admin/android-tv-update"&&method==="GET")return success(response,await deviceAdmin.updateStatus());
        const pairingMatch = path.match(/^\/api\/admin\/devices\/pairing\/([A-Za-z0-9_-]{12,80})\/(approve|reject)$/);
        if (pairingMatch && method === "POST") { const [, id, action] = pairingMatch, result = action === "approve" ? await deviceAdmin.approve(id, await readBody(request)) : await deviceAdmin.reject(id); await logs.add({ category: "devices", action: `pairing-${action}`, message: `Pareamento de dispositivo ${action === "approve" ? "aprovado" : "recusado"}.` }); return success(response, result); }
        const deviceMatch = path.match(/^\/api\/admin\/devices\/([A-Za-z0-9_-]{12,80})(?:\/(revoke))?$/);
        if (deviceMatch) { const [, id, action] = deviceMatch; if (method === "PUT" && !action) return success(response, await deviceAdmin.updateDevice(id, await readBody(request))); if (method === "POST" && action === "revoke") { const result = await deviceAdmin.revokeDevice(id); await logs.add({ category: "devices", action: "device-revoked", message: "Dispositivo revogado." }); return success(response, result); } if (method === "DELETE" && !action) { const result = await deviceAdmin.removeDevice(id); await logs.add({ category: "devices", action: "device-removed", message: "Dispositivo removido." }); return success(response, result); } }
        if (path === "/api/admin/parental" && method === "GET") return success(response, await parental.settings());
        if (path === "/api/admin/parental/code" && method === "PUT") {
            const result = await parental.setCode((await readBody(request)).code);
            await logs.add({ category: "profiles", action: "parental-code-changed", message: "Código parental atualizado." });
            return success(response, result);
        }
        if (path === "/api/admin/parental/groups" && method === "PUT") return success(response, await parental.groups((await readBody(request)).groups));
        const parentalProfile = path.match(/^\/api\/admin\/parental\/profiles\/([a-z0-9-]+)\/(content|monitoring|extend)$/);
        if (parentalProfile) {
            const [, id, action] = parentalProfile;
            if (action === "content" && method === "GET") return success(response, await parental.content(id, Object.fromEntries(url.searchParams)));
            if (action === "content" && method === "PUT") return success(response, await parental.decide(id, await readBody(request)));
            if (action === "monitoring" && method === "GET") return success(response, await parental.monitoring(id));
            if (action === "extend" && method === "POST") return success(response, await parental.extend(id));
        }
        if (path === "/api/admin/profiles" && method === "GET") return success(response, await services.profiles.list());
        if (path === "/api/admin/profiles" && method === "POST") { const profile = await services.profiles.create(await readBody(request)); await logs.add({ category: "profiles", action: "profile-created", message: `Perfil ${profile.id} criado.` }); return success(response, profile, 201); }
        const profileMatch = path.match(/^\/api\/admin\/profiles\/([a-z0-9-]+)(?:\/(clear-favorites|clear-progress|clear-history|reset-preferences))?$/); if (profileMatch) { const [, id, action] = profileMatch; if (method === "PUT" && !action) return success(response, await services.profiles.update(id, await readBody(request))); if (method === "DELETE" && !action) return success(response, await services.profiles.remove(id)); if (method === "POST" && action) return success(response, await services.profiles.clear(id, action)); }
        if (path === "/api/admin/collections" && method === "GET") return success(response, await services.collections.list());
        if (path === "/api/admin/collections" && method === "POST") return success(response, await services.collections.create(await readBody(request)), 201);
        const collectionMatch = path.match(/^\/api\/admin\/collections\/([a-z0-9-]+)$/); if (collectionMatch) { if (method === "PUT") return success(response, await services.collections.update(collectionMatch[1], await readBody(request))); if (method === "DELETE") return success(response, await services.collections.remove(collectionMatch[1])); }
        if (path === "/api/admin/logs" && method === "GET") return success(response, await logs.list(Object.fromEntries(url.searchParams)));
        if (path === "/api/admin/logs" && method === "DELETE") { await logs.clear(); return success(response, { cleared: true }); }
        throw new NotFoundError("Rota administrativa não encontrada.");
    };
    function success(response, data, status = 200) { send(response, status, { ok: true, data, csrf: sessionCsrf(data) }); }
    function sessionCsrf(data) { return data?.csrf || undefined; }
}
