const els = {
  processPill: document.getElementById("process-pill"),
  processPillText: document.getElementById("process-pill-text"),
  authPill: document.getElementById("auth-pill"),
  authPillText: document.getElementById("auth-pill-text"),
  tierBadge: document.getElementById("tier-badge"),
  heroTitle: document.getElementById("hero-title"),
  agentMeta: document.getElementById("agent-meta"),
  errorBanner: document.getElementById("error-banner"),
  agyInstallBox: document.getElementById("agy-install-box"),
  installSpinner: document.getElementById("install-spinner"),
  installTitle: document.getElementById("install-title"),
  installCmdPreview: document.getElementById("install-cmd-preview"),
  installAgyBtn: document.getElementById("install-agy-btn"),
  retryAcpBtn: document.getElementById("retry-acp-btn"),
  oauthWaitingBox: document.getElementById("oauth-waiting-box"),
  oauthUrlBox: document.getElementById("oauth-url-box"),
  oauthUrlLink: document.getElementById("oauth-url-link"),
  copyOauthBtn: document.getElementById("copy-oauth-btn"),
  cancelOauthBtn: document.getElementById("cancel-oauth-btn"),
  loginGoogleBtn: document.getElementById("login-google-btn"),
  loginGoogleLabel: document.getElementById("login-google-label"),
  loginEnterpriseBtn: document.getElementById("login-enterprise-btn"),
  toggleApikeyBtn: document.getElementById("toggle-apikey-btn"),
  checkAuthBtn: document.getElementById("check-auth-btn"),
  testSessionBtn: document.getElementById("test-session-btn"),
  logoutBtn: document.getElementById("logout-btn"),
  sessionCard: document.getElementById("session-card"),
  sessionIdBadge: document.getElementById("session-id-badge"),
  tierDetail: document.getElementById("tier-detail"),
  currentModel: document.getElementById("current-model"),
  modelSelect: document.getElementById("model-select"),
  thoughtRow: document.getElementById("thought-row"),
  thoughtList: document.getElementById("thought-list"),
  modesList: document.getElementById("modes-list"),
  pidLabel: document.getElementById("pid-label"),
  // Settings modal
  toggleSettingsBtn: document.getElementById("toggle-settings-btn"),
  closeSettingsBtn: document.getElementById("close-settings-btn"),
  settingsModal: document.getElementById("settings-modal"),
  configForm: document.getElementById("config-form"),
  cfgBinary: document.getElementById("cfg-binary"),
  cfgCwd: document.getElementById("cfg-cwd"),
  cfgGeminiDir: document.getElementById("cfg-gemini-dir"),
  cfgAppDataDir: document.getElementById("cfg-app-data-dir"),
  stopAcpBtn: document.getElementById("stop-acp-btn"),
  // API key
  apikeyForm: document.getElementById("apikey-form"),
  apiKeyInput: document.getElementById("api-key-input"),
  // Inspector drawer
  toggleInspectorBtn: document.getElementById("toggle-inspector-btn"),
  closeInspectorBtn: document.getElementById("close-inspector-btn"),
  inspectorDrawer: document.getElementById("inspector-drawer"),
  wireCountBadge: document.getElementById("wire-count-badge"),
  wireList: document.getElementById("wire-list"),
  clearWireBtn: document.getElementById("clear-wire-btn"),
  filterButtons: Array.from(document.querySelectorAll(".filter-btn")),
  toast: document.getElementById("toast"),
  // API Gateway elements
  gatewayPill: document.getElementById("gateway-pill"),
  gatewayPillText: document.getElementById("gateway-pill-text"),
  gatewayReqStat: document.getElementById("gateway-req-stat"),
  gatewayTokStat: document.getElementById("gateway-tok-stat"),
  openaiBaseUrl: document.getElementById("openai-base-url"),
  anthropicBaseUrl: document.getElementById("anthropic-base-url"),
  copyOpenaiUrlBtn: document.getElementById("copy-openai-url-btn"),
  copyAnthropicUrlBtn: document.getElementById("copy-anthropic-url-btn"),
  createKeyForm: document.getElementById("create-key-form"),
  newKeyName: document.getElementById("new-key-name"),
  apiKeysList: document.getElementById("api-keys-list"),
  toggleRequireKey: document.getElementById("toggle-require-key"),
  toggleFallbackModel: document.getElementById("toggle-fallback-model"),
  snippetTabs: Array.from(document.querySelectorAll(".snippet-tab")),
  snippetCode: document.getElementById("snippet-code"),
  copySnippetBtn: document.getElementById("copy-snippet-btn"),
  apiLogsList: document.getElementById("api-logs-list"),
  clearApiLogsBtn: document.getElementById("clear-api-logs-btn"),
};

let currentSnapshot = null;
let currentGateway = null;
let currentServerInfo = {
  openAiBaseUrl: `${window.location.origin}/v1`,
  anthropicBaseUrl: window.location.origin,
};
let activeSnippetTab = "curl";
const revealedKeyIds = new Set();
let wireEntries = [];
let wireFilter = "all";
let configInitialized = false;
let clientError = null;
let toastTimer = null;

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, 2200);
}

function formatErrorMessage(raw) {
  const text = raw instanceof Error ? raw.message : String(raw);
  if (text.includes("no Gemini Enterprise license found")) {
    return `${text} — Tip: Personal Google accounts don't use Gemini Enterprise. Click "Continue with Google" instead.`;
  }
  return text;
}

function showClientError(err) {
  clientError = formatErrorMessage(err);
  els.errorBanner.textContent = clientError;
  els.errorBanner.classList.remove("hidden");
}

function clearClientError() {
  clientError = null;
}

async function postJson(url, body = {}) {
  clearClientError();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function setPill(pillEl, textEl, variant, label) {
  pillEl.className = `pill pill-${variant}`;
  textEl.textContent = label;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function sendApiJson(url, method = "POST", body = undefined) {
  clearClientError();
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    if (res.status === 404 && (url.startsWith("/api/keys") || url.startsWith("/api/gateway"))) {
      throw new Error(
        "Server GraviToKey lama masih berjalan di port ini. Tutup server lama lalu jalankan run.bat (atau restart server) dan refresh halaman ini.",
      );
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  if (data.gateway) {
    renderGateway(data.gateway);
  }
  return data;
}

async function fetchGatewayFallback() {
  try {
    const res = await fetch("/api/gateway");
    if (res.status === 404) {
      setPill(els.gatewayPill, els.gatewayPillText, "danger", "Restart Server");
      els.apiKeysList.innerHTML =
        `<div class="empty-api-logs">Server lama masih berjalan di port ini. Jalankan <code>run.bat</code> untuk restart server lalu refresh browser.</div>`;
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    if (data.serverInfo) {
      currentServerInfo = data.serverInfo;
    }
    if (data.gateway) {
      renderGateway(data.gateway);
    }
  } catch {
    // Ignore transient startup errors
  }
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    showToast("Copy failed");
  }
}

function maskKey(key) {
  if (!key || key.length < 14) return "••••••••";
  return `${key.slice(0, 8)}••••••••••••${key.slice(-4)}`;
}

function getPrimaryKeyToken() {
  const keys = currentGateway?.keys ?? [];
  const active = keys.find((k) => k.enabled) ?? keys[0];
  return active?.key || "gtk-your-api-key";
}

function getActiveModelForSnippet() {
  return currentSnapshot?.lastSession?.models?.currentModelId || "gemini-4-neon-high";
}

function renderSnippet() {
  const baseUrl = currentServerInfo.openAiBaseUrl;
  const anthropicUrl = currentServerInfo.anthropicBaseUrl;
  const apiKey = getPrimaryKeyToken();
  const model = getActiveModelForSnippet();

  if (activeSnippetTab === "curl") {
    els.snippetCode.textContent =
`curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer ${apiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "messages": [{"role": "user", "content": "Hello!"}]
  }'`;
  } else if (activeSnippetTab === "openai") {
    els.snippetCode.textContent =
`import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: "${apiKey}",
});

const res = await client.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: "Hello from GraviToKey!" }],
});`;
  } else if (activeSnippetTab === "claude") {
    els.snippetCode.textContent =
`# Run Claude Code against GraviToKey:
export ANTHROPIC_BASE_URL="${anthropicUrl}"
export ANTHROPIC_AUTH_TOKEN="${apiKey}"
export ANTHROPIC_MODEL="claude-sonnet-5-5-high"
claude`;
  } else {
    els.snippetCode.textContent =
`OpenAI Compatible Provider Settings:
  Base URL : ${baseUrl}
  API Key  : ${apiKey}
  Model ID : ${model}

Works with Cursor, Cline, Roo Code, OpenCode, Continue, etc.`;
  }
}

function renderGateway(gateway) {
  if (!gateway) return;
  currentGateway = gateway;

  const ready =
    currentSnapshot?.processStatus === "connected" &&
    currentSnapshot?.authStatus === "authenticated";
  setPill(
    els.gatewayPill,
    els.gatewayPillText,
    ready ? "success" : "warning",
    ready ? "Ready" : "Login Required",
  );

  els.gatewayReqStat.textContent = `${gateway.stats?.totalRequests ?? 0} reqs`;
  els.gatewayTokStat.textContent = `${gateway.stats?.totalTokens ?? 0} tok`;

  els.openaiBaseUrl.textContent = currentServerInfo.openAiBaseUrl;
  els.anthropicBaseUrl.textContent = currentServerInfo.anthropicBaseUrl;

  els.toggleRequireKey.checked = Boolean(gateway.settings?.requireApiKey);
  els.toggleFallbackModel.checked = Boolean(gateway.settings?.fallbackUnknownModel);

  // Keys list
  els.apiKeysList.innerHTML = "";
  const keys = gateway.keys ?? [];
  if (keys.length === 0) {
    els.apiKeysList.innerHTML = `<div class="empty-api-logs">No API keys yet. Click + New Key to generate one.</div>`;
  } else {
    for (const item of keys) {
      const card = document.createElement("div");
      card.className = `api-key-item${item.enabled ? "" : " disabled-key"}`;

      const top = document.createElement("div");
      top.className = "api-key-top";

      const nameWrap = document.createElement("div");
      nameWrap.className = "api-key-name-wrap";

      const nameEl = document.createElement("span");
      nameEl.className = "api-key-name";
      nameEl.textContent = item.name;
      nameWrap.appendChild(nameEl);

      const metaEl = document.createElement("span");
      metaEl.className = "api-key-meta";
      metaEl.textContent = `${item.requestCount} req · ${item.totalTokens} tok`;

      top.appendChild(nameWrap);
      top.appendChild(metaEl);

      const tokenRow = document.createElement("div");
      tokenRow.className = "api-key-token-row";

      const secret = document.createElement("span");
      secret.className = "api-key-secret";
      const isRevealed = revealedKeyIds.has(item.id);
      secret.textContent = isRevealed ? item.key : maskKey(item.key);
      secret.title = isRevealed ? item.key : "Click Show to reveal";

      const showBtn = document.createElement("button");
      showBtn.type = "button";
      showBtn.className = "btn-mini";
      showBtn.textContent = isRevealed ? "Hide" : "Show";
      showBtn.addEventListener("click", () => {
        if (revealedKeyIds.has(item.id)) {
          revealedKeyIds.delete(item.id);
        } else {
          revealedKeyIds.add(item.id);
        }
        renderGateway(currentGateway);
      });

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-mini btn-mini-accent";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", () => copyText(item.key, `Copied ${item.name}`));

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "btn-mini";
      toggleBtn.textContent = item.enabled ? "Pause" : "Enable";
      toggleBtn.addEventListener("click", async () => {
        try {
          await sendApiJson(`/api/keys/${encodeURIComponent(item.id)}`, "PATCH", {
            enabled: !item.enabled,
          });
          showToast(item.enabled ? "Key paused" : "Key enabled");
        } catch (err) {
          showClientError(err);
        }
      });

      const regenBtn = document.createElement("button");
      regenBtn.type = "button";
      regenBtn.className = "btn-mini";
      regenBtn.title = "Rotate secret token";
      regenBtn.textContent = "Rotate";
      regenBtn.addEventListener("click", async () => {
        try {
          await sendApiJson(`/api/keys/${encodeURIComponent(item.id)}/regenerate`, "POST", {});
          revealedKeyIds.add(item.id);
          showToast("API key rotated");
        } catch (err) {
          showClientError(err);
        }
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-mini btn-mini-danger";
      delBtn.textContent = "✕";
      delBtn.title = "Delete key";
      delBtn.addEventListener("click", async () => {
        try {
          await sendApiJson(`/api/keys/${encodeURIComponent(item.id)}`, "DELETE");
          showToast("Key deleted");
        } catch (err) {
          showClientError(err);
        }
      });

      tokenRow.append(secret, showBtn, copyBtn, toggleBtn, regenBtn, delBtn);
      card.append(top, tokenRow);
      els.apiKeysList.appendChild(card);
    }
  }

  // Recent logs
  const logs = gateway.recentLogs ?? [];
  els.apiLogsList.innerHTML = "";
  if (logs.length === 0) {
    els.apiLogsList.innerHTML = `<div class="empty-api-logs">No API requests yet. Call /v1/chat/completions or /v1/messages to test!</div>`;
  } else {
    for (const log of logs.slice(0, 20)) {
      const row = document.createElement("div");
      row.className = "api-log-row";

      const left = document.createElement("div");
      left.className = "api-log-left";

      const status = document.createElement("span");
      status.className = `api-log-status ${log.status >= 200 && log.status < 300 ? "ok" : "err"}`;
      status.textContent = String(log.status);

      const model = document.createElement("span");
      model.className = "api-log-model";
      model.textContent = `${log.endpoint} · ${log.resolvedModel}${log.stream ? " (sse)" : ""}`;
      if (log.error) model.title = log.error;

      left.append(status, model);

      const right = document.createElement("span");
      right.className = "api-log-right";
      right.textContent = `${log.durationMs}ms · ${log.inputTokens + log.outputTokens}t`;

      row.append(left, right);
      els.apiLogsList.appendChild(row);
    }
  }

  renderSnippet();
}

function renderSnapshot(snapshot) {
  currentSnapshot = snapshot;

  if (!configInitialized && snapshot.config) {
    els.cfgBinary.value = snapshot.config.binaryPath || "agy";
    els.cfgCwd.value = snapshot.config.cwd || "";
    els.cfgGeminiDir.value = snapshot.config.geminiDir || "";
    els.cfgAppDataDir.value = snapshot.config.appDataDir || "";
    configInitialized = true;
  }

  const info = snapshot.initializeResult?.agentInfo;
  if (snapshot.processStatus === "connected") {
    setPill(els.processPill, els.processPillText, "success", info ? `v${info.version}` : "Connected");
    els.pidLabel.textContent = snapshot.pid ? `PID ${snapshot.pid}` : "";
  } else if (snapshot.processStatus === "starting") {
    setPill(els.processPill, els.processPillText, "warning", "Starting");
    els.pidLabel.textContent = "";
  } else if (snapshot.processStatus === "error") {
    setPill(els.processPill, els.processPillText, "danger", "Error");
    els.pidLabel.textContent = "";
  } else {
    setPill(els.processPill, els.processPillText, "neutral", "Stopped");
    els.pidLabel.textContent = "";
  }

  const isAuthed = snapshot.authStatus === "authenticated";
  const isAuthenticating = snapshot.authStatus === "authenticating";
  const agyMissing = snapshot.agyInstalled === false;
  const agyInstalling = snapshot.agyInstalling === true;

  if (agyInstalling) {
    setPill(els.authPill, els.authPillText, "warning", "Installing agy");
    els.heroTitle.textContent = "Installing Antigravity CLI";
    els.agentMeta.textContent = "Downloading and setting up agy CLI in the background...";
  } else if (agyMissing) {
    setPill(els.authPill, els.authPillText, "warning", "Setup Required");
    els.heroTitle.textContent = "Install Antigravity CLI";
    els.agentMeta.textContent = "Install agy in one click to connect ACP and unlock API keys.";
  } else if (isAuthed) {
    setPill(els.authPill, els.authPillText, "success", "Authenticated");
    els.heroTitle.textContent = "Connected to GraviToKey";
    els.agentMeta.textContent = info
      ? `${info.name} v${info.version} · Ready for ACP sessions`
      : "ACP session verified and ready";
  } else if (isAuthenticating) {
    setPill(els.authPill, els.authPillText, "warning", "Waiting for OAuth");
    els.heroTitle.textContent = "Sign in with Google";
    els.agentMeta.textContent = "Approve GraviToKey ACP access in the opened browser tab.";
  } else if (snapshot.authStatus === "unauthenticated") {
    setPill(els.authPill, els.authPillText, "warning", "Login Required");
    els.heroTitle.textContent = "Sign in to GraviToKey";
    els.agentMeta.textContent = "Authenticate via Google OAuth to unlock ACP models and sessions.";
  } else if (snapshot.authStatus === "error") {
    setPill(els.authPill, els.authPillText, "danger", "Auth Failed");
    els.heroTitle.textContent = "Authentication Failed";
    els.agentMeta.textContent = "Check the error below or inspect ACP Logs.";
  } else {
    setPill(els.authPill, els.authPillText, "neutral", "Checking");
    els.heroTitle.textContent = "GraviToKey";
    els.agentMeta.textContent =
      snapshot.processStatus === "stopped"
        ? "ACP server is stopped. Open Settings to start."
        : "Initializing ACP handshake...";
  }

  if (snapshot.tier?.name) {
    els.tierBadge.textContent = snapshot.tier.name;
    els.tierBadge.classList.remove("hidden");
  } else {
    els.tierBadge.classList.add("hidden");
  }

  const displayedError = snapshot.lastError || clientError;
  if (displayedError) {
    els.errorBanner.textContent = formatErrorMessage(displayedError);
    els.errorBanner.classList.remove("hidden");
  } else {
    els.errorBanner.classList.add("hidden");
  }

  els.agyInstallBox.classList.toggle("hidden", !agyMissing && !agyInstalling);
  els.installSpinner.classList.toggle("hidden", !agyInstalling);
  els.installTitle.textContent = agyInstalling
    ? "Installing Antigravity CLI..."
    : "Antigravity CLI (agy) not detected";
  els.installCmdPreview.textContent =
    snapshot.platform === "win32"
      ? "irm https://antigravity.google/cli/install.ps1 | iex"
      : "curl -fsSL https://antigravity.google/cli/install.sh | bash";
  els.installAgyBtn.disabled = agyInstalling;
  els.retryAcpBtn.disabled = agyInstalling;
  els.installAgyBtn.textContent = agyInstalling ? "Installing agy..." : "Install Antigravity (agy)";

  els.oauthWaitingBox.classList.toggle("hidden", !isAuthenticating);
  if (isAuthenticating && snapshot.oauthUrl) {
    els.oauthUrlLink.href = snapshot.oauthUrl;
    els.oauthUrlLink.textContent = snapshot.oauthUrl;
    els.oauthUrlBox.classList.remove("hidden");
  } else {
    els.oauthUrlBox.classList.add("hidden");
  }

  const connected = snapshot.processStatus === "connected";
  els.loginGoogleBtn.disabled = agyMissing || agyInstalling || isAuthenticating || snapshot.processStatus === "starting";
  els.loginEnterpriseBtn.disabled = agyMissing || agyInstalling || isAuthenticating || snapshot.processStatus === "starting";
  els.toggleApikeyBtn.disabled = agyMissing || agyInstalling || isAuthenticating;
  if (agyMissing || agyInstalling) {
    els.apikeyForm.classList.add("hidden");
  }
  els.checkAuthBtn.disabled = !connected || isAuthenticating;
  els.testSessionBtn.disabled = !connected || isAuthenticating;
  els.logoutBtn.disabled = !connected || isAuthenticating;

  els.loginGoogleLabel.textContent = isAuthenticating
    ? "Waiting for Google OAuth..."
    : isAuthed
      ? "Re-authenticate with Google"
      : "Continue with Google";

  if (snapshot.lastSession && isAuthed) {
    els.sessionCard.classList.remove("hidden");
    els.sessionIdBadge.textContent = snapshot.lastSession.sessionId;
    els.currentModel.textContent = snapshot.lastSession.models?.currentModelId || "default";

    if (snapshot.tier) {
      const safeUri =
        snapshot.tier.upgradeUri && /^https?:\/\//i.test(snapshot.tier.upgradeUri)
          ? snapshot.tier.upgradeUri
          : null;
      els.tierDetail.innerHTML = safeUri
        ? `<a href="${escapeHtml(safeUri)}" target="_blank" rel="noopener noreferrer">${escapeHtml(snapshot.tier.name)}</a>`
        : escapeHtml(snapshot.tier.name);
    } else {
      els.tierDetail.textContent = "Active";
    }

    els.modelSelect.innerHTML = "";
    const availableModels = snapshot.lastSession.models?.availableModels ?? [];
    for (const model of availableModels) {
      const opt = document.createElement("option");
      opt.value = model.modelId;
      opt.textContent = model.name || model.modelId;
      opt.selected = model.modelId === snapshot.lastSession.models?.currentModelId;
      els.modelSelect.appendChild(opt);
    }
    els.modelSelect.disabled = !connected || isAuthenticating || availableModels.length === 0;

    const thoughtOpt = (snapshot.lastSession.configOptions ?? []).find(
      (opt) => opt.id === "thought_level",
    );
    els.thoughtList.innerHTML = "";
    if (thoughtOpt && Array.isArray(thoughtOpt.options) && thoughtOpt.options.length > 0) {
      els.thoughtRow.classList.remove("hidden");
      for (const choice of thoughtOpt.options) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = choice.value === thoughtOpt.currentValue ? "chip active" : "chip";
        btn.textContent = choice.name || choice.value;
        btn.disabled = !connected || isAuthenticating;
        btn.addEventListener("click", () => switchConfigOption("thought_level", choice.value, choice.name));
        els.thoughtList.appendChild(btn);
      }
    } else {
      els.thoughtRow.classList.add("hidden");
    }

    els.modesList.innerHTML = "";
    for (const mode of snapshot.lastSession.modes?.availableModes ?? []) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        mode.id === snapshot.lastSession.modes?.currentModeId ? "chip active" : "chip";
      btn.textContent = mode.name || mode.id;
      btn.title = mode.description || "";
      btn.disabled = !connected || isAuthenticating;
      btn.addEventListener("click", () => switchMode(mode.id, mode.name));
      els.modesList.appendChild(btn);
    }
  } else {
    els.sessionCard.classList.add("hidden");
  }

  if (currentGateway) {
    renderGateway(currentGateway);
  } else {
    renderSnippet();
  }
}

function shouldShowWireEntry(entry) {
  if (wireFilter === "all") return true;
  if (wireFilter === "stderr") return entry.direction === "stderr";
  return entry.direction === "outbound" || entry.direction === "inbound";
}

function createWireNode(entry) {
  const details = document.createElement("details");
  details.className = "wire-item";

  const summary = document.createElement("summary");
  const left = document.createElement("div");
  left.className = "wire-left";

  const dir = document.createElement("span");
  dir.className = `wire-dir dir-${entry.direction}`;
  dir.textContent = entry.direction;

  const text = document.createElement("span");
  text.className = "wire-summary-text";
  text.textContent = entry.summary;

  left.appendChild(dir);
  left.appendChild(text);

  const time = document.createElement("span");
  time.className = "wire-time";
  time.textContent = new Date(entry.timestamp).toLocaleTimeString();

  summary.appendChild(left);
  summary.appendChild(time);

  const pre = document.createElement("pre");
  pre.className = "wire-json";
  pre.textContent = JSON.stringify(entry.payload, null, 2);

  details.appendChild(summary);
  details.appendChild(pre);
  return details;
}

function renderWireLog() {
  els.wireCountBadge.textContent = String(wireEntries.length);
  const filtered = wireEntries.filter(shouldShowWireEntry);
  els.wireList.innerHTML = "";
  if (filtered.length === 0) {
    els.wireList.innerHTML = `<div class="empty-wire">No matching ACP events yet.</div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  for (const entry of filtered) {
    frag.appendChild(createWireNode(entry));
  }
  els.wireList.appendChild(frag);
  els.wireList.scrollTop = els.wireList.scrollHeight;
}

function appendWireEntry(entry) {
  wireEntries.push(entry);
  if (wireEntries.length > 250) {
    wireEntries.shift();
  }
  els.wireCountBadge.textContent = String(wireEntries.length);
  if (!shouldShowWireEntry(entry)) return;
  if (els.wireList.querySelector(".empty-wire")) {
    els.wireList.innerHTML = "";
  }
  els.wireList.appendChild(createWireNode(entry));
  els.wireList.scrollTop = els.wireList.scrollHeight;
}

async function switchModel(modelId) {
  try {
    els.modelSelect.disabled = true;
    await postJson("/api/session/model", { modelId });
    showToast(`Model: ${modelId}`);
  } catch (err) {
    showClientError(err);
  } finally {
    els.modelSelect.disabled = false;
  }
}

async function switchMode(modeId, label) {
  try {
    await postJson("/api/session/mode", { modeId });
    showToast(`Mode: ${label || modeId}`);
  } catch (err) {
    showClientError(err);
  }
}

async function switchConfigOption(configId, value, label) {
  try {
    await postJson("/api/session/config", { configId, value });
    showToast(`Thinking: ${label || value}`);
  } catch (err) {
    showClientError(err);
  }
}

els.modelSelect.addEventListener("change", (event) => {
  const target = event.target;
  if (target && target.value) {
    void switchModel(target.value);
  }
});

// Actions
els.installAgyBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/acp/install-agy", {});
    showToast("Antigravity CLI (agy) installed!");
  } catch (err) {
    showClientError(err);
  }
});

els.retryAcpBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/acp/start", {});
    showToast("ACP connection checked");
  } catch (err) {
    showClientError(err);
  }
});

els.loginGoogleBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/auth/login", { methodId: "oauth-personal" });
    showToast("Google OAuth verified");
  } catch (err) {
    showClientError(err);
  }
});

els.loginEnterpriseBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/auth/login", { methodId: "oauth-business" });
    showToast("Enterprise OAuth verified");
  } catch (err) {
    showClientError(err);
  }
});

els.cancelOauthBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/acp/start", {});
    showToast("OAuth cancelled");
  } catch (err) {
    showClientError(err);
  }
});

els.checkAuthBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/auth/check");
    showToast("Status refreshed");
  } catch (err) {
    showClientError(err);
  }
});

els.testSessionBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/session/test");
    showToast("New ACP session verified");
  } catch (err) {
    showClientError(err);
  }
});

els.logoutBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/auth/logout");
    showToast("Logged out");
  } catch (err) {
    showClientError(err);
  }
});

els.copyOauthBtn.addEventListener("click", async () => {
  if (!currentSnapshot?.oauthUrl) return;
  try {
    await navigator.clipboard.writeText(currentSnapshot.oauthUrl);
    showToast("OAuth URL copied");
  } catch {
    // Ignore clipboard error
  }
});

els.toggleApikeyBtn.addEventListener("click", () => {
  els.apikeyForm.classList.toggle("hidden");
  if (!els.apikeyForm.classList.contains("hidden")) {
    els.apiKeyInput.focus();
  }
});

els.apikeyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const apiKey = els.apiKeyInput.value.trim();
  if (!apiKey) return;
  try {
    await postJson("/api/auth/login", { methodId: "gemini-api-key", apiKey });
    els.apiKeyInput.value = "";
    els.apikeyForm.classList.add("hidden");
    showToast("Authenticated with API key");
  } catch (err) {
    showClientError(err);
  }
});

// Settings modal
els.toggleSettingsBtn.addEventListener("click", () => {
  if (currentSnapshot?.config) {
    els.cfgBinary.value = currentSnapshot.config.binaryPath || "agy";
    els.cfgCwd.value = currentSnapshot.config.cwd || "";
    els.cfgGeminiDir.value = currentSnapshot.config.geminiDir || "";
    els.cfgAppDataDir.value = currentSnapshot.config.appDataDir || "";
  }
  els.settingsModal.classList.remove("hidden");
});

els.closeSettingsBtn.addEventListener("click", () => {
  els.settingsModal.classList.add("hidden");
});

els.settingsModal.addEventListener("click", (event) => {
  if (event.target === els.settingsModal) {
    els.settingsModal.classList.add("hidden");
  }
});

els.configForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await postJson("/api/acp/start", {
      binaryPath: els.cfgBinary.value.trim() || "agy",
      cwd: els.cfgCwd.value.trim(),
      geminiDir: els.cfgGeminiDir.value.trim(),
      appDataDir: els.cfgAppDataDir.value.trim(),
    });
    els.settingsModal.classList.add("hidden");
    showToast("ACP server restarted");
  } catch (err) {
    showClientError(err);
  }
});

els.stopAcpBtn.addEventListener("click", async () => {
  try {
    await postJson("/api/acp/stop");
    els.settingsModal.classList.add("hidden");
    showToast("ACP server stopped");
  } catch (err) {
    showClientError(err);
  }
});

// Inspector drawer
els.toggleInspectorBtn.addEventListener("click", () => {
  els.inspectorDrawer.classList.toggle("hidden");
});

els.closeInspectorBtn.addEventListener("click", () => {
  els.inspectorDrawer.classList.add("hidden");
});

els.clearWireBtn.addEventListener("click", async () => {
  await postJson("/api/wire/clear");
});

for (const btn of els.filterButtons) {
  btn.addEventListener("click", () => {
    wireFilter = btn.dataset.filter || "all";
    for (const other of els.filterButtons) {
      other.classList.toggle("active", other === btn);
    }
    renderWireLog();
  });
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    els.settingsModal.classList.add("hidden");
    els.inspectorDrawer.classList.add("hidden");
  }
});

// Gateway actions
els.copyOpenaiUrlBtn.addEventListener("click", () => {
  void copyText(currentServerInfo.openAiBaseUrl, "OpenAI Base URL copied");
});

els.copyAnthropicUrlBtn.addEventListener("click", () => {
  void copyText(currentServerInfo.anthropicBaseUrl, "Anthropic Base URL copied");
});

els.createKeyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = els.newKeyName.value.trim();
  try {
    const res = await sendApiJson("/api/keys", "POST", { name });
    if (res.key?.id) {
      revealedKeyIds.add(res.key.id);
    }
    if (res.gateway) {
      renderGateway(res.gateway);
    }
    els.newKeyName.value = "";
    showToast("New API key created");
  } catch (err) {
    showClientError(err);
  }
});

els.toggleRequireKey.addEventListener("change", async () => {
  try {
    await sendApiJson("/api/gateway/settings", "POST", {
      requireApiKey: els.toggleRequireKey.checked,
    });
    showToast(els.toggleRequireKey.checked ? "API key required" : "API key check disabled");
  } catch (err) {
    showClientError(err);
  }
});

els.toggleFallbackModel.addEventListener("change", async () => {
  try {
    await sendApiJson("/api/gateway/settings", "POST", {
      fallbackUnknownModel: els.toggleFallbackModel.checked,
    });
    showToast(
      els.toggleFallbackModel.checked
        ? "Unknown models fallback to active"
        : "Strict model matching enabled",
    );
  } catch (err) {
    showClientError(err);
  }
});

for (const tab of els.snippetTabs) {
  tab.addEventListener("click", () => {
    activeSnippetTab = tab.dataset.snippet || "curl";
    for (const other of els.snippetTabs) {
      other.classList.toggle("active", other === tab);
    }
    renderSnippet();
  });
}

els.copySnippetBtn.addEventListener("click", () => {
  void copyText(els.snippetCode.textContent || "", "Snippet copied");
});

els.clearApiLogsBtn.addEventListener("click", async () => {
  try {
    await sendApiJson("/api/gateway/logs/clear", "POST", {});
    showToast("API logs cleared");
  } catch (err) {
    showClientError(err);
  }
});

// SSE connection
const events = new EventSource("/api/events");

events.addEventListener("init", (event) => {
  const payload = JSON.parse(event.data);
  wireEntries = payload.wire || [];
  if (payload.serverInfo) {
    currentServerInfo = payload.serverInfo;
  }
  renderSnapshot(payload.snapshot);
  if (payload.gateway) {
    renderGateway(payload.gateway);
  } else {
    void fetchGatewayFallback();
  }
  renderWireLog();
});

events.addEventListener("state", (event) => {
  renderSnapshot(JSON.parse(event.data));
});

events.addEventListener("gateway", (event) => {
  renderGateway(JSON.parse(event.data));
});

events.addEventListener("wire", (event) => {
  appendWireEntry(JSON.parse(event.data));
});

events.addEventListener("wire_cleared", () => {
  wireEntries = [];
  renderWireLog();
});
