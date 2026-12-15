(function () {
  "use strict";
  const el = Object.fromEntries(Array.from(document.querySelectorAll("[id]")).map(node => [node.id, node]));
  const chats = new Map(), pending = new Map(), approvals = new Map(), replies = new Map();
  const profiles = {
    current: { vm: "current", project: "codex-automation" },
    other: { vm: "other", project: "codex-automation" },
    ao: { vm: "current", project: "agent-orchestrator-poc" },
    fusion: { vm: "current", project: "FusionClawTest" }
  };
  const dedicatedProfile = document.body.dataset.relayProfile === "other" ? "other" : null;
  let profileId = dedicatedProfile || "current", vmStates = {}, catalogs = {}, modelSettings = {};
  let socket, key = "", relay = "", online = false, stopped = true, connecting = false, reconnectTimer, attempt = 0, epoch = 0;
  let selected = crypto.randomUUID();
  const selections = new Map([[profileId, selected]]);
  let device = null, selectedFiles = [], uploading = false, uploadCancelled = false;
  let wasConnected = false;
  const fragment = new URLSearchParams(location.hash.slice(1));
  el.relayUrl.value = fragment.get("relay") || (location.hostname.endsWith("github.io") ? el.relayUrl.defaultValue : location.origin);
  el.accessKey.value = fragment.get("key") || "";
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);

  function chat(id) {
    if (!chats.has(id)) chats.set(id, { messages: new Map(), active: false, ...profiles[profileId] });
    return chats.get(id);
  }
  function notice(message) { el.notice.textContent = message || ""; }
  function controls() {
    const connected = socket && socket.readyState === WebSocket.OPEN;
    if (connected && !wasConnected) el.connectionSettings.open = false;
    if (stopped) el.connectionSettings.open = true;
    wasConnected = Boolean(connected);
    const profile = profiles[profileId];
    online = Boolean(vmStates[profile.vm]);
    const available = (catalogs[profile.vm] || []).includes(profile.project);
    const waiting = [...pending.values()].some(value => value.conversation === selected && value.vm === profile.vm);
    el.send.disabled = uploading || !navigator.onLine || !connected || !online || chat(selected).active || waiting || !available;
    el.cancel.disabled = !navigator.onLine || !connected || !online || !chat(selected).active;
    el.project.replaceChildren(new Option(profile.project, profile.project));
    el.status.textContent = !navigator.onLine ? "Offline" : stopped ? "Disconnected" : !connected ? "Connecting…" : online ? "VM connected" : "Waiting for VM";
    const model = modelSettings[profile.vm];
    el.modelInfo.textContent = connected && online && model ? model : "";
    for (const button of el.targets.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.profile === profileId));
      const missing = button.dataset.profile === "fusion" && !(catalogs.current || []).includes("FusionClawTest");
      button.disabled = uploading || missing;
      if (button.dataset.profile === "fusion") button.textContent = missing ? "FusionClawTest · coming soon" : "FusionClawTest";
    }
    el.connectButton.disabled = !stopped;
    el.disconnectButton.disabled = stopped;
    el.accessKey.disabled = !stopped;
    el.relayUrl.disabled = !stopped;
    el.rememberDevice.hidden = Boolean(device);
    el.rememberDevice.disabled = !connected || uploading;
    el.forgetDevice.hidden = !device;
    el.accessKeyLabel.hidden = Boolean(device);
    el.accessKey.required = !device;
    el.deviceStatus.textContent = device ? "This browser or app is remembered. Other devices still need the key." : "Other devices will still need the access key.";
    el.fileInput.disabled = uploading;
    el.newChat.disabled = uploading;
    el.conversation.disabled = uploading;
    el.cancelUpload.hidden = !uploading;
    el.message.required = selectedFiles.length === 0;
  }
  function render() {
    el.messages.replaceChildren();
    const turns = [];
    for (const item of chat(selected).messages.values()) {
      if (item.role === "user" || !turns.length) turns.push([]);
      turns[turns.length - 1].push(item);
    }
    for (const turn of turns.reverse()) {
      const exchange = document.createElement("section");
      exchange.className = "message-turn";
      for (const item of turn) {
        const row = document.createElement("article");
        row.className = "message " + (item.role === "user" ? "user" : "assistant");
        const name = document.createElement("strong"), body = document.createElement("p");
        name.textContent = item.role === "user" ? "You" : "Codex";
        body.textContent = item.text;
        row.append(name, body); exchange.append(row);
        if (item.attachments && item.attachments.length) {
          const files = document.createElement("p"); files.className = "sent-attachments";
          files.textContent = item.attachments.map(file => "📎 " + file.name).join("\n"); row.append(files);
        }
      }
      el.messages.append(exchange);
    }
    el.conversation.replaceChildren();
    for (const [id, value] of chats) {
      const profile = profiles[profileId];
      if (value.vm !== profile.vm || value.project !== profile.project) continue;
      const first = [...value.messages.values()].find(message => message.role === "user");
      const option = new Option(first ? first.text.slice(0, 60) : "New conversation", id);
      el.conversation.add(option);
    }
    el.conversation.value = selected;
    if (chat(selected).project) el.project.value = chat(selected).project;
    el.activity.textContent = chat(selected).activity || "";
    renderRequests(); renderAttachments(); controls();
  }
  function callRelay(value) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Relay is disconnected"));
    const data = { id: crypto.randomUUID(), ...value };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { replies.delete(data.id); reject(new Error("Request timed out. Reconnect and try again.")); }, 30000);
      replies.set(data.id, { resolve, reject, timer });
      try { socket.send(JSON.stringify(data)); }
      catch (error) { clearTimeout(timer); replies.delete(data.id); reject(error); }
    });
  }
  function rejectReplies() {
    for (const reply of replies.values()) { clearTimeout(reply.timer); reply.reject(new Error("Connection interrupted; your draft is preserved.")); }
    replies.clear();
  }
  function clearFiles(abort) {
    if (abort) for (const item of selectedFiles) if (item.scope) callRelay({ ...item.scope, action: "upload.abort", upload: item.id }).catch(() => {});
    selectedFiles = []; el.fileInput.value = ""; renderAttachments();
  }
  function renderAttachments() {
    el.attachments.replaceChildren();
    for (const item of selectedFiles) {
      const row = document.createElement("div"); row.className = "attachment";
      const text = document.createElement("span"); text.textContent = item.file.name + " (" + (item.file.size / 1048576).toFixed(2) + " MiB)";
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Remove";
      remove.disabled = uploading; remove.setAttribute("aria-label", "Remove " + item.file.name);
      remove.addEventListener("click", () => {
        if (item.scope) callRelay({ ...item.scope, action: "upload.abort", upload: item.id }).catch(() => {});
        selectedFiles = selectedFiles.filter(file => file !== item); renderAttachments(); controls();
      });
      row.append(text, remove); el.attachments.append(row);
    }
  }
  function command(value) {
    if (!socket || socket.readyState !== WebSocket.OPEN || (!online && value.action !== "sync")) throw new Error("VM is offline");
    const data = Object.assign({ id: crypto.randomUUID(), conversation: selected, vm: profiles[profileId].vm }, value);
    if (data.action !== "sync") pending.set(data.id, data);
    socket.send(JSON.stringify(data));
    controls();
    return data;
  }
  function renderRequests() {
    el.requests.replaceChildren();
    for (const request of approvals.values()) {
      if (request.conversation !== selected) continue;
      const section = document.createElement("section"); section.className = "request";
      const title = document.createElement("strong");
      title.textContent = request.method.includes("requestUserInput") ? "Codex has a question" : "Your approval is needed";
      section.append(title);
      const respond = result => {
        try { command({ action: "answer", requestId: request.requestId, result }); }
        catch (error) { notice(error.message); }
      };
      if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(request.method)) {
        const detail = document.createElement("pre");
        detail.textContent = JSON.stringify(request.params, null, 2); section.append(detail);
        for (const [label, decision] of [["Approve once", "accept"], ["Decline", "decline"], ["Cancel", "cancel"]]) {
          const button = document.createElement("button"); button.textContent = label;
          button.addEventListener("click", () => respond({ decision })); section.append(button);
        }
      } else if (request.method === "item/permissions/requestApproval") {
        const detail = document.createElement("pre");
        detail.textContent = JSON.stringify(request.params, null, 2); section.append(detail);
        for (const [label, permissions] of [["Approve for this turn", request.params.permissions || {}], ["Decline", {}]]) {
          const button = document.createElement("button"); button.textContent = label;
          button.addEventListener("click", () => respond({ permissions, scope: "turn" })); section.append(button);
        }
      } else if (request.method === "item/tool/requestUserInput") {
        const answers = new Map();
        for (const question of request.params.questions || []) {
          const label = document.createElement("label"); label.textContent = question.question;
          const input = document.createElement("input"); input.maxLength = 4000;
          const options = (question.options || []).map(option => option.label).join(" / ");
          if (options) { const hint = document.createElement("small"); hint.textContent = options; label.append(hint); }
          label.append(input); section.append(label); answers.set(question.id, input);
        }
        const button = document.createElement("button"); button.textContent = "Submit answers";
        button.addEventListener("click", () => {
          if ([...answers.values()].some(input => !input.value.trim())) { notice("Answer each question."); return; }
          respond({ answers: Object.fromEntries([...answers].map(([id, input]) => [id, { answers: [input.value] }])) });
        });
        section.append(button);
      } else if (request.method === "mcpServer/elicitation/request" && request.canRespond === true) {
        const detail = document.createElement("p");
        detail.textContent = request.params.message;
        section.append(detail);
        for (const [label, action] of [["Approve once", "accept"], ["Decline", "decline"], ["Cancel", "cancel"]]) {
          const button = document.createElement("button"); button.textContent = label;
          button.addEventListener("click", () => respond({ action })); section.append(button);
        }
      } else {
        const text = document.createElement("p"); text.textContent = "This prompt needs the native Codex client. Stop the turn to continue there.";
        section.append(text);
      }
      el.requests.append(section);
    }
  }
  function receive(value) {
    if (dedicatedProfile && value.vm && value.vm !== profiles[dedicatedProfile].vm) return;
    if (replies.has(value.id) && ["upload.result", "device.remembered", "device.forgotten", "error"].includes(value.type)) {
      const reply = replies.get(value.id); replies.delete(value.id); clearTimeout(reply.timer);
      if (value.type === "error") reply.reject(new Error(value.message));
      else reply.resolve(value.type === "upload.result" ? value.result : value);
      return;
    }
    if (value.type === "connection") {
      vmStates = value.vms || { current: value.online };
      // The relay requests history on browser connect; bridges publish it on reconnect.
      // Another client sync here doubles every snapshot and used to disconnect the VM.
      if (Object.values(vmStates).some(Boolean)) pending.clear();
    } else if (value.type === "catalog") {
      catalogs[value.vm || "current"] = value.projects;
      modelSettings[value.vm || "current"] = value.model ? value.model + (value.effort ? " · " + value.effort + " reasoning" : "") : "";
    } else if (value.type === "conversation") {
      Object.assign(chat(value.conversation), { project: value.project, vm: value.vm || "current", active: Boolean(value.active) });
    } else if (["message", "delta"].includes(value.type)) {
      const messages = chat(value.conversation).messages;
      if (value.type === "delta") {
        const item = messages.get(value.id) || { id: value.id, role: "assistant", text: "" };
        item.text += value.text; messages.set(value.id, item);
      } else {
        if (value.replaces) messages.delete(value.replaces);
        messages.set(value.id, value);
      }
    } else if (value.type === "status") {
      Object.assign(chat(value.conversation), { activity: value.text, active: value.active });
      if (!value.active) for (const [id, request] of approvals) if (request.conversation === value.conversation) approvals.delete(id);
    } else if (value.type === "request") approvals.set((value.vm || "current") + ":" + value.requestId, value);
    else if (value.type === "resolved") approvals.delete((value.vm || "current") + ":" + value.requestId);
    else if (value.type === "ack") pending.delete(value.id);
    else if (value.type === "error") {
      const failed = pending.get(value.id);
      if (failed && failed.action === "send") Object.assign(chat(failed.conversation), { active: false, activity: "Send failed" });
      pending.delete(value.id); notice(value.message);
    }
    render();
  }
  function scheduleReconnect(generation) {
    clearTimeout(reconnectTimer);
    if (generation !== epoch || stopped || !navigator.onLine) return;
    reconnectTimer = setTimeout(() => connect(generation), Math.min(30000, 1000 * 2 ** attempt++));
  }
  async function connect(generation) {
    if (generation !== epoch || stopped || connecting) return;
    connecting = true;
    try {
      if (!navigator.onLine) return;
      const body = { role: "browser" }, headers = { "Content-Type": "application/json" };
      if (device && !key) body.device = await CodexDevice.proof(relay, device);
      else headers.Authorization = "Bearer " + key;
      const response = await fetch(relay + "/api/ticket", { method: "POST", credentials: "omit", redirect: "error", headers, body: JSON.stringify(body) });
      if (!response.ok) {
        const error = new Error(response.status === 401 ? "Invalid access key" : "Relay unavailable (HTTP " + response.status + ")");
        error.fatal = [401, 403].includes(response.status); throw error;
      }
      const ticket = (await response.json()).ticket;
      if (generation !== epoch || stopped) return;
      socket = new WebSocket(relay.replace(/^http/, "ws") + "/api/socket?ticket=" + encodeURIComponent(ticket));
      socket.onopen = () => { attempt = 0; notice(""); controls(); };
      socket.onmessage = event => { if (generation === epoch) receive(JSON.parse(event.data)); };
      socket.onclose = () => {
        if (generation !== epoch || stopped) return;
        rejectReplies();
        online = false; el.status.textContent = "Reconnecting…";
        if (pending.size) { notice("Connection interrupted. Delivery is uncertain; wait for history before sending again."); pending.clear(); }
        controls(); scheduleReconnect(generation);
      };
    } catch (error) {
      if (generation !== epoch || stopped) return;
      if (error.fatal) {
        notice(error.message); stopped = true; key = ""; el.accessKey.value = "";
        if (device) { await CodexDevice.forget(relay).catch(() => {}); device = null; }
      }
      else { notice(navigator.onLine ? "Connection interrupted. Reconnecting…" : "You’re offline. Chat will reconnect when the internet returns."); scheduleReconnect(generation); }
      controls();
    } finally {
      connecting = false;
    }
  }
  el.connectForm.addEventListener("submit", async event => {
    event.preventDefault();
    try {
      const url = new URL(el.relayUrl.value);
      if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Use an HTTPS relay address");
      if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Enter only the relay origin");
      relay = url.origin; key = el.accessKey.value.trim();
      if (!device || device.origin !== relay) device = await CodexDevice.load(relay).catch(() => null);
      if (key.length < 32 && !device) throw new Error("Enter the complete access key");
      el.accessKey.value = ""; stopped = false; epoch++; connect(epoch); controls();
    } catch (error) { notice(error.message); }
  });
  function disconnect() {
    stopped = true; epoch++; clearTimeout(reconnectTimer); key = ""; online = false;
    rejectReplies(); uploadCancelled = true;
    if (socket) socket.close(); socket = null; el.accessKey.value = "";
    clearFiles(false);
    chats.clear(); approvals.clear(); pending.clear(); vmStates = {}; catalogs = {}; modelSettings = {}; selected = crypto.randomUUID();
    selections.clear(); selections.set(profileId, selected);
    el.status.textContent = "Disconnected"; notice(""); render();
  }
  el.disconnectButton.addEventListener("click", disconnect);
  el.rememberDevice.addEventListener("click", async () => {
    el.rememberDevice.disabled = true;
    try {
      const prepared = await CodexDevice.prepare();
      const name = /iPhone|iPad/.test(navigator.userAgent) ? "iPhone or iPad app" : "This browser";
      const result = await callRelay({ action: "device.remember", public_key: prepared.publicKey, name });
      const remembered = { ...prepared, id: result.device_id, origin: relay };
      await CodexDevice.save(relay, remembered); device = remembered; key = "";
      notice("This device is remembered. You can reopen this app without the access key.");
    } catch (error) { notice(error.message); }
    controls();
  });
  el.forgetDevice.addEventListener("click", async () => {
    const previous = device; stopped = true;
    try {
      if (socket && socket.readyState === WebSocket.OPEN) await callRelay({ action: "device.forget", device_id: previous.id });
    } catch (_) { /* Removing the non-exportable private key also removes local access. */ }
    await CodexDevice.forget(previous.origin).catch(() => {}); device = null; disconnect();
    notice("This device was forgotten. Use the access key to connect again.");
  });
  el.composer.addEventListener("submit", async event => {
    event.preventDefault();
    if (uploading) return;
    const generation = epoch;
    uploadCancelled = false;
    try {
      const text = el.message.value.trim(); if (!text && !selectedFiles.length) return;
      const files = selectedFiles.slice(), metadata = [];
      if (files.length) {
        uploading = true; uploadCancelled = false; controls(); renderAttachments();
        const scope = { vm: profiles[profileId].vm, project: profiles[profileId].project, conversation: selected };
        for (const item of files) {
          if (generation !== epoch || uploadCancelled) throw new Error("Upload cancelled; your draft is preserved.");
          item.scope = scope;
          const call = value => {
            if (generation !== epoch || uploadCancelled) throw new Error("Upload cancelled; your draft is preserved.");
            return callRelay(value);
          };
          metadata.push(await CodexUpload.send(item, call, scope, amount => {
            el.uploadProgress.textContent = "Uploading " + item.file.name + " · " + Math.round(amount * 100) + "%";
          }));
        }
      }
      if (generation !== epoch || uploadCancelled) throw new Error("Upload cancelled; your draft is preserved.");
      const sent = command({ action: "send", project: profiles[profileId].project, text, approve_for_me: el.approveForMe.checked, attachments: metadata.map(file => file.id) });
      Object.assign(chat(selected), { project: el.project.value, active: true, activity: "Sending…" });
      chat(selected).messages.set(sent.id, { id: sent.id, role: "user", text, attachments: metadata });
      clearFiles(false);
      el.message.value = ""; notice(""); render();
    } catch (error) { notice(error.message); }
    finally { uploading = false; el.uploadProgress.textContent = ""; renderAttachments(); controls(); }
  });
  el.fileInput.addEventListener("change", () => {
    try {
      const files = Array.from(el.fileInput.files); CodexUpload.validate(selectedFiles.map(item => item.file).concat(files));
      selectedFiles.push(...files.map(file => ({ id: crypto.randomUUID(), file }))); notice("");
    } catch (error) { notice(error.message); }
    el.fileInput.value = ""; renderAttachments(); controls();
  });
  el.cancelUpload.addEventListener("click", () => {
    uploadCancelled = true;
    for (const item of selectedFiles) if (item.scope) callRelay({ ...item.scope, action: "upload.abort", upload: item.id }).catch(() => {});
  });
  el.cancel.addEventListener("click", () => { try { command({ action: "cancel" }); } catch (error) { notice(error.message); } });
  el.newChat.addEventListener("click", () => { clearFiles(true); selected = crypto.randomUUID(); selections.set(profileId, selected); render(); });
  el.conversation.addEventListener("change", () => { clearFiles(true); selected = el.conversation.value; selections.set(profileId, selected); render(); });
  for (const button of el.targets.querySelectorAll("button")) button.addEventListener("click", () => {
    if (dedicatedProfile) return;
    clearFiles(true); uploadCancelled = false;
    selections.set(profileId, selected);
    profileId = button.dataset.profile;
    const profile = profiles[profileId];
    selected = selections.get(profileId) || [...chats].reverse().find(([, value]) => value.vm === profile.vm && value.project === profile.project)?.[0] || crypto.randomUUID();
    selections.set(profileId, selected);
    notice(""); render();
  });
  window.addEventListener("offline", () => {
    clearTimeout(reconnectTimer);
    notice("You’re offline. Chat needs an internet connection; messages will not be queued.");
    if (socket) socket.close();
    controls();
  });
  window.addEventListener("online", () => {
    if (!stopped) { clearTimeout(reconnectTimer); connect(epoch); }
    else notice("");
    controls();
  });
  if ("serviceWorker" in navigator) window.addEventListener("load", () => {
    navigator.serviceWorker.register("./relay-sw.js", { scope: "./", updateViaCache: "none" }).catch(() => {
      console.warn("Offline app shell could not be installed; online chat is still available.");
    });
  });
  render();
  (async () => {
    try {
      const origin = new URL(el.relayUrl.value).origin;
      device = await CodexDevice.load(origin) || null;
      if (device && !el.accessKey.value) { relay = origin; stopped = false; epoch++; connect(epoch); }
      controls();
    } catch (_) { /* Key sign-in remains available when device storage is unavailable. */ }
  })();
}());
