(function (root) {
  "use strict";
  const MAX_FILE = 10 * 1024 * 1024, MAX_FILES = 3, CHUNK = 128 * 1024;
  function encode(buffer) {
    const bytes = new Uint8Array(buffer), parts = [];
    for (let offset = 0; offset < bytes.length; offset += 16384) parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 16384)));
    return btoa(parts.join(""));
  }
  root.CodexUpload = {
    MAX_FILE, MAX_FILES,
    validate(files) {
      if (files.length > MAX_FILES) throw new Error("Attach up to three files per message.");
      for (const file of files) if (file.size > MAX_FILE) throw new Error(file.name + " is larger than 10 MiB.");
    },
    async send(item, call, scope, progress) {
      const base = { ...scope, upload: item.id };
      const initial = await call({ ...base, action: "upload.begin", name: item.file.name, size: item.file.size });
      for (let offset = initial.received; offset < item.file.size; offset += CHUNK) {
        const buffer = await item.file.slice(offset, offset + CHUNK).arrayBuffer();
        const received = await call({ ...base, action: "upload.chunk", offset, data: encode(buffer) });
        progress(item.file.size ? received.received / item.file.size : 1);
      }
      const hash = await crypto.subtle.digest("SHA-256", await item.file.arrayBuffer());
      const sha256 = [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      const metadata = await call({ ...base, action: "upload.finish", sha256 });
      progress(1);
      return metadata;
    }
  };
}(window));
