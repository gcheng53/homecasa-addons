"use strict";

// Only these two read-only HA commands may use this connection. Never proxy
// commands or credentials supplied by an HTTP caller.
function createRegistryReader({ WebSocket, haUrl, token, timeoutMs = 8000, ttlMs = 60000, now = Date.now }) {
    let cache = null;
    let pending = null;
    const root = haUrl.replace(/\/+$/, "").replace(/^http/, "ws");
    const url = root + (/\/(?:core|api)$/.test(root) ? "/websocket" : "/api/websocket");
    async function read() {
        if (cache && cache.until > now()) return cache.value;
        if (pending) return pending;
        pending = new Promise((resolve, reject) => {
            let socket;
            let settled = false;
            let authenticated = false;
            let entities;
            let devices;
            const timer = setTimeout(() => finish(new Error("Registry request timed out")), timeoutMs);
            function finish(error) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (socket) socket.close();
                if (error) return reject(error);
                const deviceMap = new Map(devices.map(device => [device.id, device]));
                const value = {
                    entities: entities.map(entity => ({
                        ...entity,
                        device_connections: deviceMap.get(entity.device_id)?.connections || [],
                        device_identifiers: deviceMap.get(entity.device_id)?.identifiers || [],
                    })),
                    devices,
                };
                cache = { until: now() + ttlMs, value };
                resolve(value);
            }
            try {
                socket = new WebSocket(url, { maxPayload: 8 * 1024 * 1024 });
                socket.on("error", () => finish(new Error("Registry connection failed")));
                socket.on("close", () => finish(new Error("Registry connection closed")));
                socket.on("message", raw => {
                    let message;
                    try { message = JSON.parse(String(raw)); } catch { return; }
                    if (message.type === "auth_required") {
                        socket.send(JSON.stringify({ type: "auth", access_token: token }));
                    } else if (message.type === "auth_invalid") {
                        finish(new Error("Registry authentication failed"));
                    } else if (message.type === "auth_ok" && !authenticated) {
                        authenticated = true;
                        socket.send(JSON.stringify({ id: 1, type: "config/entity_registry/list" }));
                        socket.send(JSON.stringify({ id: 2, type: "config/device_registry/list" }));
                    } else if (authenticated && message.type === "result" && [1, 2].includes(message.id)) {
                        if (!message.success || !Array.isArray(message.result))
                            return finish(new Error("Registry read was not accepted"));
                        if (message.id === 1) entities = message.result;
                        else devices = message.result;
                        if (entities && devices) finish();
                    }
                });
            } catch {
                finish(new Error("Registry connection failed"));
            }
        });
        try { return await pending; } finally { pending = null; }
    }
    return { read };
}

module.exports = { createRegistryReader };
