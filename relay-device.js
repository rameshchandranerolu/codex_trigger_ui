(function (root) {
  "use strict";
  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("codex-chat-device-v1", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("devices");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("Device storage is unavailable"));
    });
  }
  async function store(origin, value, remove) {
    const db = await database();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction("devices", value || remove ? "readwrite" : "readonly");
        const table = transaction.objectStore("devices");
        const request = remove ? table.delete(origin) : value ? table.put(value, origin) : table.get(origin);
        let result;
        request.onsuccess = () => { result = request.result; };
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = () => reject(new Error("Could not save device sign-in"));
      });
    } finally { db.close(); }
  }
  function encode(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  root.CodexDevice = {
    load: origin => store(origin),
    save: (origin, value) => store(origin, value),
    forget: origin => store(origin, null, true),
    async prepare() {
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      return { privateKey: pair.privateKey, publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey) };
    },
    async proof(origin, device) {
      const response = await fetch(origin + "/api/device/challenge", { method: "POST", credentials: "omit", redirect: "error",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_id: device.id }) });
      if (!response.ok) {
        const error = new Error(response.status === 401 ? "This device is no longer remembered. Sign in once with the access key." : "Device sign-in is unavailable");
        error.fatal = [401, 403].includes(response.status); throw error;
      }
      const { challenge } = await response.json();
      const message = new TextEncoder().encode("codex-relay-device-v1\n" + location.origin + "\n" + device.id + "\n" + challenge);
      const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, device.privateKey, message);
      return { id: device.id, challenge, signature: encode(signature) };
    }
  };
}(window));
