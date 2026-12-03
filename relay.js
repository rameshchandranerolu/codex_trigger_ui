(function () {
  "use strict";
  const el = Object.fromEntries(Array.from(document.querySelectorAll("[id]")).map(node => [node.id, node]));
  const chats = new Map(), pending = new Map(), approvals = new Map();
  const profiles = {
    current: { vm: "current", project: "codex-automation" },
    other: { vm: "other", project: "codex-automation" },
    ao: { vm: "current", project: "agent-orchestrator-poc" },
    fusion: { vm: "current", project: "FusionClawTest" }
  };
  let profileId = "current", vmStates = {}, catalogs = {};
  let socket, key = "", relay = "", online = false, stopped = true, connecting = false, reconnectTimer, attempt = 0, epoch = 0;
  let selected = crypto.randomUUID();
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
    const profile = profiles[profileId];
    online = Boolean(vmStates[profile.vm]);
    const available = (catalogs[profile.vm] || []).includes(profile.project);
    el.send.disabled = !navigator.onLine || !connected || !online || chat(selected).active || pending.size > 0 || !available;
    el.cancel.disabled = !navigator.onLine || !connected || !online || !chat(selected).active;
    el.project.replaceChildren(new Option(profile.project, profile.project));
    el.status.textContent = !navigator.onLine ? "Offline" : stopped ? "Disconnected" : !connected ? "Connecting…" : online ? "VM connected" : "Waiting for VM";
    for (const button of el.targets.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.profile === profileId));
      if (button.dataset.profile === "fusion") button.disabled = !(catalogs.current || []).includes("FusionClawTest");
    }
    el.connectButton.disabled = !stopped;
    el.disconnectButton.disabled = stopped;
    el.accessKey.disabled = !stopped;
    el.relayUrl.disabled = !stopped;
  }
  function render() {
    el.messages.replaceChildren();
    for (const item of chat(selected).messages.values()) {
      const row = document.createElement("article");
      row.className = "message " + (item.role === "user" ? "user" : "assistant");
      const name = document.createElement("strong"), body = document.createElement("p");
      name.textContent = item.role === "user" ? "You" : "Codex";
      body.textContent = item.text;
      row.append(name, body); el.messages.append(row);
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
    renderRequests(); controls();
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
      } else {
        const text = document.createElement("p"); text.textContent = "This prompt needs the native Codex client. Stop the turn to continue there.";
        section.append(text);
      }
      el.requests.append(section);
    }
  }
  function receive(value) {
    if (value.type === "connection") {
      vmStates = value.vms || { current: value.online };
      if (Object.values(vmStates).some(Boolean)) { pending.clear(); command({ action: "sync", vm: "*" }); }
    } else if (value.type === "catalog") {
      catalogs[value.vm || "current"] = value.projects;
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
    } else if (value.type === "request") approvals.set(value.requestId, value);
    else if (value.type === "resolved") approvals.delete(value.requestId);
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
      const response = await fetch(relay + "/api/ticket", { method: "POST", credentials: "omit", redirect: "error",
        headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ role: "browser" }) });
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
        online = false; el.status.textContent = "Reconnecting…";
        if (pending.size) { notice("Connection interrupted. Delivery is uncertain; wait for history before sending again."); pending.clear(); }
        controls(); scheduleReconnect(generation);
      };
    } catch (error) {
      if (generation !== epoch || stopped) return;
      if (error.fatal) { notice(error.message); stopped = true; key = ""; el.accessKey.value = ""; }
      else { notice(navigator.onLine ? "Connection interrupted. Reconnecting…" : "You’re offline. Chat will reconnect when the internet returns."); scheduleReconnect(generation); }
      controls();
    } finally {
      connecting = false;
    }
  }
  el.connectForm.addEventListener("submit", event => {
    event.preventDefault();
    try {
      const url = new URL(el.relayUrl.value);
      if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Use an HTTPS relay address");
      if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Enter only the relay origin");
      relay = url.origin; key = el.accessKey.value.trim();
      if (key.length < 32) throw new Error("Enter the complete access key");
      el.accessKey.value = ""; stopped = false; epoch++; connect(epoch); controls();
    } catch (error) { notice(error.message); }
  });
  el.disconnectButton.addEventListener("click", () => {
    stopped = true; epoch++; clearTimeout(reconnectTimer); key = ""; online = false;
    if (socket) socket.close(); socket = null; el.accessKey.value = "";
    chats.clear(); approvals.clear(); pending.clear(); vmStates = {}; catalogs = {}; selected = crypto.randomUUID();
    el.status.textContent = "Disconnected"; notice(""); render();
  });
  el.composer.addEventListener("submit", event => {
    event.preventDefault();
    try {
      const text = el.message.value.trim(); if (!text) return;
      const sent = command({ action: "send", project: profiles[profileId].project, text, approve_for_me: el.approveForMe.checked });
      Object.assign(chat(selected), { project: el.project.value, active: true, activity: "Sending…" });
      chat(selected).messages.set(sent.id, { id: sent.id, role: "user", text });
      el.message.value = ""; notice(""); render();
    } catch (error) { notice(error.message); }
  });
  el.cancel.addEventListener("click", () => { try { command({ action: "cancel" }); } catch (error) { notice(error.message); } });
  el.newChat.addEventListener("click", () => { selected = crypto.randomUUID(); render(); });
  el.conversation.addEventListener("change", () => { selected = el.conversation.value; render(); });
  for (const button of el.targets.querySelectorAll("button")) button.addEventListener("click", () => {
    profileId = button.dataset.profile;
    const profile = profiles[profileId];
    selected = [...chats].reverse().find(([, value]) => value.vm === profile.vm && value.project === profile.project)?.[0] || crypto.randomUUID();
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
}());
