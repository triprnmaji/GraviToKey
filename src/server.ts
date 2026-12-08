import http, { type IncomingMessage, type ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openUrlInSystemBrowser } from "./acp/browserShim.js";
import { GraviToKeyAcpClient } from "./acp/client.js";
import type { AcpConfig } from "./acp/types.js";
import { ApiKeyStore, type GatewaySettings } from "./api/keyStore.js";
import { handleV1Request } from "./api/v1Router.js";
import { logTag, printCartoonBanner, printGatewayCard } from "./cli/terminalUi.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(PROJECT_ROOT, "public");

const PORT = Number(process.env.PORT || 4310);
const HOST = process.env.HOST || "127.0.0.1";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024;

class HttpBodyError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new HttpBodyError(413, "Request body exceeds 25 MB limit");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpBodyError(400, "Invalid JSON request body");
  }
}

function serveStaticFile(res: ServerResponse, urlPath: string): boolean {
  const cleanPath = urlPath === "/" ? "/index.html" : urlPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    return false;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return false;
  }
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const content = fs.readFileSync(resolved);
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": content.byteLength,
    "cache-control": "no-store",
  });
  res.end(content);
  return true;
}

const initialConfig: AcpConfig = {
  binaryPath: process.env.AGY_BIN || "agy",
  cwd: process.cwd(),
  geminiDir: process.env.AGY_GEMINI_DIR || "",
  appDataDir: process.env.AGY_APP_DATA_DIR || "",
};

const oauthCallbackEndpoint = `http://${HOST}:${PORT}/internal/oauth-url`;
const acpClient = new GraviToKeyAcpClient(initialConfig, oauthCallbackEndpoint);
const keyStore = new ApiKeyStore(path.join(PROJECT_ROOT, ".gravitokey"));

function getServerInfo(req?: IncomingMessage) {
  const rawHost = req?.headers.host?.trim() || "";
  const safeHost = /^[a-zA-Z0-9.\-:[\]]+$/.test(rawHost) ? rawHost : `${HOST}:${PORT}`;
  const origin = `http://${safeHost}`;
  return {
    host: HOST,
    port: PORT,
    origin,
    openAiBaseUrl: `${origin}/v1`,
    anthropicBaseUrl: origin,
  };
}

const sseClients = new Set<ServerResponse>();

function broadcastSse(eventName: string, data: unknown): void {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

let lastLoggedProcessStatus = "";
let lastLoggedAuthStatus = "";
let lastLoggedApiId = "";

acpClient.on("state", (snapshot) => {
  broadcastSse("state", snapshot);

  if (snapshot.processStatus !== lastLoggedProcessStatus) {
    lastLoggedProcessStatus = snapshot.processStatus;
    if (snapshot.processStatus === "connected") {
      const info = snapshot.initializeResult?.agentInfo;
      logTag("ACP", "mint", info ? `${info.name} v${info.version} connected` : "ACP connected");
    } else if (snapshot.processStatus === "error" && snapshot.lastError) {
      logTag("WARN", "coral", snapshot.lastError);
    } else if (snapshot.processStatus === "stopped" && !snapshot.agyInstalled) {
      logTag("WARN", "sunny", "agy CLI not detected — open UI to install in one click");
    }
  }

  if (snapshot.authStatus !== lastLoggedAuthStatus) {
    lastLoggedAuthStatus = snapshot.authStatus;
    if (snapshot.authStatus === "authenticated") {
      const tier = snapshot.tier?.name ? ` (${snapshot.tier.name})` : "";
      logTag("AUTH", "mint", `Authenticated${tier}`);
    } else if (snapshot.authStatus === "unauthenticated" && snapshot.agyInstalled) {
      logTag("AUTH", "sunny", `Login required — open http://${HOST}:${PORT}`);
    } else if (snapshot.authStatus === "authenticating") {
      logTag("AUTH", "cobalt", "Waiting for Google OAuth in browser...");
    }
  }
});

acpClient.on("wire", (entry) => {
  broadcastSse("wire", entry);
});

acpClient.on("wire_cleared", () => {
  broadcastSse("wire_cleared", {});
});

keyStore.on("updated", (gatewaySnapshot) => {
  broadcastSse("gateway", gatewaySnapshot);
  const newest = gatewaySnapshot.recentLogs[0];
  if (newest && newest.id !== lastLoggedApiId) {
    lastLoggedApiId = newest.id;
    const tone = newest.status >= 200 && newest.status < 300 ? "mint" : "coral";
    const totalTok = newest.inputTokens + newest.outputTokens;
    logTag(
      "API",
      tone,
      `${newest.status} ${newest.endpoint} · ${newest.resolvedModel}${newest.stream ? " (sse)" : ""} · ${newest.durationMs}ms · ${totalTok} tok`,
    );
  }
});

const server = http.createServer(async (req, res) => {
  const method = req.method || "GET";
  const parsedUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const pathname = parsedUrl.pathname;

  try {
    if (await handleV1Request(req, res, pathname, { acpClient, keyStore, readJsonBody })) {
      return;
    }

    if (method === "GET" && pathname === "/health") {
      const snap = acpClient.getSnapshot();
      sendJson(res, 200, {
        ok: true,
        processStatus: snap.processStatus,
        authStatus: snap.authStatus,
      });
      return;
    }

    if (method === "GET" && pathname === "/api/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      res.write(`event: init\ndata: ${JSON.stringify({
        snapshot: acpClient.getSnapshot(),
        wire: acpClient.getWireHistory(),
        gateway: keyStore.getSnapshot(),
        serverInfo: getServerInfo(req),
      })}\n\n`);

      sseClients.add(res);
      const pingTimer = setInterval(() => {
        try {
          res.write(": ping\n\n");
        } catch {
          clearInterval(pingTimer);
          sseClients.delete(res);
        }
      }, 15_000);

      req.on("close", () => {
        clearInterval(pingTimer);
        sseClients.delete(res);
      });
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      sendJson(res, 200, {
        snapshot: acpClient.getSnapshot(),
        wire: acpClient.getWireHistory(),
        gateway: keyStore.getSnapshot(),
        serverInfo: getServerInfo(req),
      });
      return;
    }

    if (method === "GET" && pathname === "/api/gateway") {
      sendJson(res, 200, {
        ok: true,
        gateway: keyStore.getSnapshot(),
        serverInfo: getServerInfo(req),
      });
      return;
    }

    if (method === "POST" && pathname === "/api/keys") {
      const body = await readJsonBody<{ name?: string }>(req);
      const created = keyStore.createKey(body.name);
      sendJson(res, 201, { ok: true, key: created, gateway: keyStore.getSnapshot() });
      return;
    }

    if (pathname.startsWith("/api/keys/")) {
      const rest = pathname.slice("/api/keys/".length);
      if (method === "POST" && rest.endsWith("/regenerate")) {
        const keyId = decodeURIComponent(rest.slice(0, -"/regenerate".length));
        const updated = keyStore.regenerateKey(keyId);
        if (!updated) {
          sendJson(res, 404, { error: "API key not found" });
          return;
        }
        sendJson(res, 200, { ok: true, key: updated, gateway: keyStore.getSnapshot() });
        return;
      }

      const keyId = decodeURIComponent(rest);
      if (method === "PATCH") {
        const body = await readJsonBody<{ name?: string; enabled?: boolean }>(req);
        const updated = keyStore.updateKey(keyId, body);
        if (!updated) {
          sendJson(res, 404, { error: "API key not found" });
          return;
        }
        sendJson(res, 200, { ok: true, key: updated, gateway: keyStore.getSnapshot() });
        return;
      }

      if (method === "DELETE") {
        const deleted = keyStore.deleteKey(keyId);
        if (!deleted) {
          sendJson(res, 404, { error: "API key not found" });
          return;
        }
        sendJson(res, 200, { ok: true, gateway: keyStore.getSnapshot() });
        return;
      }
    }

    if (method === "POST" && pathname === "/api/gateway/settings") {
      const body = await readJsonBody<Partial<GatewaySettings>>(req);
      const settings = keyStore.updateSettings({
        ...(typeof body.requireApiKey === "boolean" ? { requireApiKey: body.requireApiKey } : {}),
        ...(typeof body.fallbackUnknownModel === "boolean"
          ? { fallbackUnknownModel: body.fallbackUnknownModel }
          : {}),
        ...(typeof body.defaultModelId === "string" ? { defaultModelId: body.defaultModelId.trim() } : {}),
        ...(typeof body.includeReasoningInContent === "boolean"
          ? { includeReasoningInContent: body.includeReasoningInContent }
          : {}),
      });
      sendJson(res, 200, { ok: true, settings, gateway: keyStore.getSnapshot() });
      return;
    }

    if (method === "POST" && pathname === "/api/gateway/logs/clear") {
      keyStore.clearLogs();
      sendJson(res, 200, { ok: true, gateway: keyStore.getSnapshot() });
      return;
    }

    if (method === "POST" && pathname === "/internal/oauth-url") {
      const body = await readJsonBody<{ url?: string }>(req);
      if (typeof body.url === "string" && body.url.trim()) {
        acpClient.recordOAuthUrl(body.url.trim());
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "POST" && pathname === "/api/acp/start") {
      const body = await readJsonBody<Partial<AcpConfig>>(req);
      const snapshot = await acpClient.start({
        binaryPath: typeof body.binaryPath === "string" && body.binaryPath.trim()
          ? body.binaryPath.trim()
          : initialConfig.binaryPath,
        cwd: typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : initialConfig.cwd,
        geminiDir: typeof body.geminiDir === "string" ? body.geminiDir.trim() : "",
        appDataDir: typeof body.appDataDir === "string" ? body.appDataDir.trim() : "",
      });
      sendJson(res, 200, { ok: true, snapshot });
      return;
    }

    if (method === "POST" && pathname === "/api/acp/stop") {
      await acpClient.stop();
      sendJson(res, 200, { ok: true, snapshot: acpClient.getSnapshot() });
      return;
    }

    if (method === "POST" && pathname === "/api/acp/install-agy") {
      const snapshot = await acpClient.installAgy();
      sendJson(res, 200, { ok: true, snapshot });
      return;
    }

    if (method === "POST" && pathname === "/api/auth/check") {
      await acpClient.probeAuthStatus();
      sendJson(res, 200, { ok: true, snapshot: acpClient.getSnapshot() });
      return;
    }

    if (method === "POST" && pathname === "/api/auth/login") {
      const body = await readJsonBody<{ methodId?: string; apiKey?: string }>(req);
      const methodId = typeof body.methodId === "string" && body.methodId.trim()
        ? body.methodId.trim()
        : "oauth-personal";

      const extraParams =
        methodId === "gemini-api-key" && typeof body.apiKey === "string" && body.apiKey.trim()
          ? { data: { apiKey: body.apiKey.trim() } }
          : undefined;

      const snapshot = await acpClient.authenticate(methodId, extraParams);
      sendJson(res, 200, { ok: true, snapshot });
      return;
    }

    if (method === "POST" && pathname === "/api/auth/logout") {
      const snapshot = await acpClient.logout();
      sendJson(res, 200, { ok: true, snapshot });
      return;
    }

    if (method === "POST" && pathname === "/api/session/test") {
      const session = await acpClient.testSession();
      sendJson(res, 200, { ok: true, session, snapshot: acpClient.getSnapshot() });
      return;
    }

    if (method === "POST" && pathname === "/api/session/model") {
      const body = await readJsonBody<{ modelId?: string }>(req);
      if (typeof body.modelId !== "string" || !body.modelId.trim()) {
        sendJson(res, 400, { error: "modelId is required" });
        return;
      }
      const snapshot = await acpClient.setModel(body.modelId.trim());
      sendJson(res, 200, { ok: true, snapshot });
      return;
    }

    if (method === "POST" && pathname === "/api/session/mode") {
      const body = await readJsonBody<{ modeId?: string }>(req);
      if (typeof body.modeId !== "string" || !body.modeId.trim()) {
        sendJson(res, 400, { error: "modeId is required" });
        return;
      }
      const snapshot = await acpClient.setMode(body.modeId.trim());
      sendJson(res, 200, { ok: true, snapshot });
      return;
    }

    if (method === "POST" && pathname === "/api/session/config") {
      const body = await readJsonBody<{ configId?: string; value?: string }>(req);
      if (
        typeof body.configId !== "string" ||
        !body.configId.trim() ||
        typeof body.value !== "string" ||
        !body.value.trim()
      ) {
        sendJson(res, 400, { error: "configId and value are required" });
        return;
      }
      const snapshot = await acpClient.setConfigOption(body.configId.trim(), body.value.trim());
      sendJson(res, 200, { ok: true, snapshot });
      return;
    }

    if (method === "POST" && pathname === "/api/wire/clear") {
      acpClient.clearWireHistory();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "GET" && serveStaticFile(res, pathname)) {
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    const statusCode = err instanceof HttpBodyError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, statusCode, { error: message, snapshot: acpClient.getSnapshot() });
  }
});

async function bootstrap(): Promise<void> {
  server.requestTimeout = 10 * 60_000;
  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        reject(
          new Error(
            `Port ${PORT} on ${HOST} is already in use by another process. Close the older GraviToKey server or run run.bat to replace it.`,
          ),
        );
        return;
      }
      reject(err);
    };
    server.once("error", onError);
    server.listen(PORT, HOST, () => {
      server.off("error", onError);
      resolve();
    });
  });

  const url = `http://${HOST}:${PORT}`;
  const activeKey = keyStore.getSnapshot().keys.find((k) => k.enabled)?.key;
  const keyPreview = activeKey ? `${activeKey.slice(0, 10)}...${activeKey.slice(-4)}` : undefined;

  if (!process.env.GRAVITOKEY_BANNER_SHOWN) {
    printCartoonBanner();
  }
  printGatewayCard({
    url,
    openAiBaseUrl: `${url}/v1`,
    anthropicBaseUrl: url,
    keyPreview,
  });

  // Auto-connect ACP server on boot
  acpClient.start().catch((err) => {
    logTag("WARN", "coral", `Initial ACP start failed: ${err instanceof Error ? err.message : err}`);
  });

  const shouldOpenBrowser =
    !process.argv.includes("--no-open") &&
    !process.env.NO_OPEN &&
    !process.env.ANTIGRAVITY_AGENT &&
    !process.env.CI;

  if (shouldOpenBrowser) {
    openUrlInSystemBrowser(url);
  }
}

async function shutdown(): Promise<void> {
  await acpClient.stop();
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});

bootstrap().catch((err) => {
  console.error("[GraviToKey] Failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
