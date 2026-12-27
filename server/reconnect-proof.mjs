import { createHmac } from "node:crypto";
import { isPrivateIpv4 } from "./network-interfaces.mjs";
import { normalizeRemoteAddress } from "./network-access.mjs";

export async function reconnectProof(deviceStore, request) {
    const id = request.headers["x-brasa-device-id"];
    const nonce = request.headers["x-brasa-reconnect-nonce"];
    const address = normalizeRemoteAddress(request.socket.localAddress);
    if (!/^[A-Za-z0-9_-]{24}$/.test(id || "") ||
        !/^[a-f0-9]{64}$/.test(nonce || "") || !isPrivateIpv4(address)) return null;

    const device = (await deviceStore.load()).devices.find((item) => item.id === id);
    const [scheme, salt, verifier] = String(device?.tokenHash || "").split(":");
    if (scheme !== "scrypt" || !/^[a-f0-9]{48}$/.test(salt) || !/^[a-f0-9]{128}$/.test(verifier)) return null;

    const origin = `http://${address}:${request.socket.localPort}`;
    const proof = createHmac("sha256", Buffer.from(verifier, "hex"))
        .update(`BRasa reconnect v1\n${id}\n${nonce}\n${origin}`)
        .digest("hex");
    return { salt, origin, proof };
}
