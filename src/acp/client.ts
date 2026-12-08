import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBrowserShim, type BrowserShimHandle } from "./browserShim.js";
import type {
  AcpAuthMethod,
  AcpClientSnapshot,
  AcpConfig,
  AcpConfigOption,
  AcpModelOption,
  AcpPromptResult,
  AcpPromptUsage,
  AcpRunPromptOptions,
  AcpWireEntry,
  AntigravityTierInfo,
  AuthStatus,
  AuthenticateResult,
  InitializeResult,
  JsonRpcMessage,
  JsonRpcNotification,
  JsonRpcResponse,
  ProcessStatus,
  SessionNewResult,
} from "./types.js";

interface PendingRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const MAX_WIRE_ENTRIES = 250;

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "AcpRpcError";
    this.code = code;
    this.data = data;
  }
}

export class AcpUpstreamError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "AcpUpstreamError";
    this.statusCode = statusCode;
  }
}

export class GraviToKeyAcpClient extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private browserShim: BrowserShimHandle | null = null;
  private stdoutBuffer = "";
  private nextRequestId = 1;
  private pending = new Map<number, PendingRequest>();
  private sessionListeners = new Map<string, (update: Record<string, unknown>) => void>();
  private sessionOpeningPromise: Promise<SessionNewResult> | null = null;
  private wireHistory: AcpWireEntry[] = [];
  private wireSeq = 0;

  private processStatus: ProcessStatus = "stopped";
  private authStatus: AuthStatus = "unknown";
  private agyInstalled = true;
  private agyInstalling = false;
  private config: AcpConfig;
  private lastError: string | null = null;
  private oauthUrl: string | null = null;
  private initializeResult: InitializeResult | null = null;
  private activeAuthMethodId: string | null = null;
  private tier: AntigravityTierInfo | null = null;
  private lastSession: SessionNewResult | null = null;
  private readonly oauthCallbackUrl: string;

  constructor(initialConfig: AcpConfig, oauthCallbackUrl: string) {
    super();
    this.config = { ...initialConfig };
    this.oauthCallbackUrl = oauthCallbackUrl;
    this.agyInstalled = this.resolveAgyBinary(this.config.binaryPath).found;
  }

  getSnapshot(): AcpClientSnapshot {
    return {
      processStatus: this.processStatus,
      authStatus: this.authStatus,
      agyInstalled: this.agyInstalled,
      agyInstalling: this.agyInstalling,
      platform: process.platform,
      config: { ...this.config },
      pid: this.child?.pid ?? null,
      lastError: this.lastError,
      oauthUrl: this.oauthUrl,
      initializeResult: this.initializeResult,
      authMethods: this.initializeResult?.authMethods ?? [],
      activeAuthMethodId: this.activeAuthMethodId,
      tier: this.tier,
      lastSession: this.lastSession,
    };
  }

  getWireHistory(): AcpWireEntry[] {
    return [...this.wireHistory];
  }

  clearWireHistory(): void {
    this.wireHistory = [];
    this.emit("wire_cleared");
  }

  recordOAuthUrl(url: string): void {
    this.oauthUrl = url;
    this.addWire("system", "Captured OAuth URL for browser login", { url });
    this.emitState();
  }

  async start(partialConfig?: Partial<AcpConfig>): Promise<AcpClientSnapshot> {
    if (this.child) {
      await this.stop();
    }

    if (partialConfig) {
      this.config = {
        ...this.config,
        ...partialConfig,
      };
    }

    this.processStatus = "starting";
    this.authStatus = "unknown";
    this.lastError = null;
    this.oauthUrl = null;
    this.initializeResult = null;
    this.tier = null;
    this.lastSession = null;

    const resolvedBinary = this.resolveAgyBinary(this.config.binaryPath);
    if (!resolvedBinary.found) {
      this.agyInstalled = false;
      this.processStatus = "stopped";
      this.authStatus = "unauthenticated";
      this.lastError =
        this.config.binaryPath === "agy" || this.config.binaryPath === "agy.exe"
          ? null
          : `ACP binary "${this.config.binaryPath}" was not found.`;
      this.addWire("system", `ACP binary "${this.config.binaryPath}" not found`, {
        binaryPath: this.config.binaryPath,
      });
      this.emitState();
      return this.getSnapshot();
    }

    this.agyInstalled = true;
    this.emitState();

    this.browserShim = createBrowserShim(this.oauthCallbackUrl);

    const env = this.buildChildEnv(this.browserShim.browserEnvValue);
    const args = this.buildCliArgs();

    this.addWire("system", `Spawning ${resolvedBinary.resolvedPath} ${args.join(" ")}`, {
      binaryPath: resolvedBinary.resolvedPath,
      args,
      cwd: this.config.cwd,
    });

    const child = spawn(resolvedBinary.resolvedPath, args, {
      cwd: this.config.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(process.platform === "win32" && /\.(cmd|bat)$/i.test(resolvedBinary.resolvedPath)
        ? { shell: true }
        : {}),
    });

    this.child = child;
    this.stdoutBuffer = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.handleStdoutChunk(chunk);
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        this.addWire("stderr", trimmed, { line: trimmed });
      }
    });

    child.on("error", (err) => {
      if (this.child !== child) return;
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.agyInstalled = false;
      }
      this.lastError = `Failed to launch "${this.config.binaryPath}": ${err.message}`;
      this.processStatus = "error";
      this.rejectAllPending(new Error(this.lastError));
      this.addWire("system", this.lastError, { error: err.message });
      this.cleanupProcessResources();
      this.emitState();
    });

    child.on("close", (code, signal) => {
      this.addWire("system", `ACP process closed (code=${code ?? "null"}, signal=${signal ?? "null"})`, {
        code,
        signal,
      });
      if (this.child !== child) return;
      const wasRunning = this.processStatus === "connected" || this.processStatus === "starting";
      this.child = null;
      this.sessionOpeningPromise = null;
      this.sessionListeners.clear();
      this.cleanupProcessResources();
      this.rejectAllPending(new Error(`ACP process exited (code=${code}, signal=${signal})`));
      if (wasRunning && this.processStatus !== "error") {
        this.processStatus = "stopped";
      }
      this.emitState();
    });

    try {
      const initResult = (await this.sendRequest(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: {
            name: "gravitokey",
            version: "0.1.0",
          },
        },
        20_000,
      )) as InitializeResult;

      this.initializeResult = initResult;
      this.processStatus = "connected";
      this.emitState();

      await this.probeAuthStatus({ retryOnUnauthenticated: true });
      return this.getSnapshot();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = message;
      this.processStatus = "error";
      this.emitState();
      throw err;
    }
  }

  async installAgy(): Promise<AcpClientSnapshot> {
    if (this.agyInstalling) {
      throw new Error("Antigravity CLI installation is already in progress");
    }

    if (this.child) {
      await this.stop();
    }

    this.agyInstalling = true;
    this.lastError = null;
    this.emitState();

    const isWindows = process.platform === "win32";
    const cmd = isWindows ? "powershell.exe" : "bash";
    const args = isWindows
      ? [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "irm https://antigravity.google/cli/install.ps1 | iex",
        ]
      : ["-lc", "curl -fsSL https://antigravity.google/cli/install.sh | bash"];

    this.addWire("system", "Installing Antigravity CLI (agy)...", { cmd, args });

    try {
      await new Promise<void>((resolve, reject) => {
        const installer = spawn(cmd, args, {
          env: { ...process.env },
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });

        let errorTail = "";
        const timer = setTimeout(() => {
          installer.kill();
          reject(new Error("Antigravity CLI installation timed out after 3 minutes"));
        }, 3 * 60_000);

        const handleData = (source: "stdout" | "stderr", chunk: Buffer | string) => {
          const text = chunk.toString();
          for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            this.addWire("system", `[install:${source}] ${trimmed}`, { line: trimmed });
            if (source === "stderr") {
              errorTail = `${errorTail}\n${trimmed}`.slice(-1000);
            }
          }
        };

        installer.stdout.on("data", (d) => handleData("stdout", d));
        installer.stderr.on("data", (d) => handleData("stderr", d));

        installer.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });

        installer.on("close", (code) => {
          clearTimeout(timer);
          if (code === 0) {
            resolve();
          } else {
            reject(
              new Error(
                `Installer exited with code ${code ?? "null"}${errorTail.trim() ? `: ${errorTail.trim()}` : ""}`,
              ),
            );
          }
        });
      });

      const resolved = this.resolveAgyBinary("agy");
      if (!resolved.found) {
        throw new Error(
          "Installer finished, but agy binary was not detected yet. Restart GraviToKey or set ACP Binary path in Settings.",
        );
      }

      this.config.binaryPath = "agy";
      this.agyInstalled = true;
      this.agyInstalling = false;
      this.emitState();

      return await this.start();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.agyInstalling = false;
      this.lastError = `Failed to install agy: ${msg}`;
      this.emitState();
      throw err;
    }
  }

  private resolveAgyBinary(configuredPath: string): { found: boolean; resolvedPath: string } {
    const raw = (configuredPath || "agy").trim();
    if (!raw) return { found: false, resolvedPath: "agy" };

    // Explicit path
    if (raw.includes("/") || raw.includes("\\")) {
      return { found: fs.existsSync(raw) && fs.statSync(raw).isFile(), resolvedPath: raw };
    }

    // Search PATH
    const pathEntries = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    const candidates =
      process.platform === "win32" && !/\.(exe|cmd|bat)$/i.test(raw)
        ? [`${raw}.exe`, `${raw}.cmd`, raw]
        : [raw];

    for (const dir of pathEntries) {
      for (const name of candidates) {
        const full = path.join(dir, name);
        try {
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            return { found: true, resolvedPath: full };
          }
        } catch {
          // Ignore unreadable PATH entries
        }
      }
    }

    // Search default agy installation directories (helpful right after install before shell PATH refreshes)
    if (raw === "agy" || raw === "agy.exe") {
      const knownPaths =
        process.platform === "win32"
          ? [
              path.join(
                process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
                "agy",
                "bin",
                "agy.exe",
              ),
              path.join(os.homedir(), ".local", "bin", "agy.exe"),
              path.join(os.homedir(), ".antigravity", "bin", "agy.exe"),
            ]
          : [
              path.join(os.homedir(), ".local", "bin", "agy"),
              path.join(os.homedir(), ".agy", "bin", "agy"),
              "/usr/local/bin/agy",
              "/opt/homebrew/bin/agy",
            ];

      for (const candidate of knownPaths) {
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return { found: true, resolvedPath: candidate };
          }
        } catch {
          // Ignore
        }
      }
    }

    return { found: false, resolvedPath: raw };
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.sessionOpeningPromise = null;
    this.sessionListeners.clear();
    this.processStatus = "stopped";
    this.authStatus = "unknown";
    this.lastError = null;
    this.oauthUrl = null;
    this.rejectAllPending(new Error("ACP client stopped"));

    if (child && !child.killed) {
      child.kill();
    }
    this.cleanupProcessResources();
    this.emitState();
  }

  async probeAuthStatus(options?: { retryOnUnauthenticated?: boolean }): Promise<AuthStatus> {
    if (this.processStatus !== "connected") {
      return this.authStatus;
    }

    try {
      await this.openFreshSession();
      this.lastError = null;
      this.emitState();
      return this.authStatus;
    } catch (err) {
      if (err instanceof AcpRpcError && err.code === -32000) {
        if (options?.retryOnUnauthenticated) {
          // Keyring auth in agy acp finishes loading ~300ms after initialize on cold start
          await new Promise((r) => setTimeout(r, 500));
          return this.probeAuthStatus({ retryOnUnauthenticated: false });
        }
        this.authStatus = "unauthenticated";
        this.tier = null;
        this.lastSession = null;
        this.lastError = null;
        this.emitState();
        return this.authStatus;
      }

      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.emitState();
      return this.authStatus;
    }
  }

  async authenticate(
    methodId = "oauth-personal",
    extraParams?: Record<string, unknown>,
  ): Promise<AcpClientSnapshot> {
    if (this.processStatus !== "connected") {
      const snap = await this.start();
      if (snap.processStatus !== "connected") {
        throw new Error(
          this.agyInstalled
            ? "ACP server is not connected."
            : "Antigravity CLI (agy) is not installed. Click Install Antigravity first.",
        );
      }
    }

    this.authStatus = "authenticating";
    this.activeAuthMethodId = methodId;
    this.lastError = null;
    this.oauthUrl = null;
    this.emitState();

    try {
      const params: Record<string, unknown> = {
        methodId,
        ...(extraParams ?? {}),
      };

      // OAuth browser login waits for the user to finish Google sign-in in their browser
      const result = (await this.sendRequest("authenticate", params, 5 * 60_000)) as AuthenticateResult;

      this.authStatus = "authenticated";
      this.oauthUrl = null;
      if (result?._meta?.antigravity?.tier) {
        this.tier = result._meta.antigravity.tier;
      }
      this.emitState();

      // Verify session/new works and populate models/modes info
      await this.testSession();
      return this.getSnapshot();
    } catch (err) {
      if (this.processStatus === "stopped") {
        return this.getSnapshot();
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.authStatus = "error";
      this.lastError = msg;
      this.emitState();
      throw err;
    }
  }

  async logout(): Promise<AcpClientSnapshot> {
    if (this.processStatus !== "connected") {
      throw new Error("ACP server is not connected");
    }

    // ACP v1 uses "logout", whereas ACP v2 uses "auth/logout"
    const primaryMethod =
      (this.initializeResult?.protocolVersion ?? 1) >= 2 ? "auth/logout" : "logout";
    const fallbackMethod = primaryMethod === "logout" ? "auth/logout" : "logout";

    try {
      await this.sendRequest(primaryMethod, {}, 15_000);
    } catch (err) {
      if (err instanceof AcpRpcError && err.code === -32601) {
        await this.sendRequest(fallbackMethod, {}, 15_000);
      } else {
        throw err;
      }
    }

    this.authStatus = "unauthenticated";
    this.activeAuthMethodId = null;
    this.tier = null;
    this.lastSession = null;
    this.oauthUrl = null;
    this.lastError = null;
    this.emitState();
    return this.getSnapshot();
  }

  async testSession(): Promise<SessionNewResult> {
    if (this.processStatus !== "connected") {
      throw new Error("ACP server is not connected");
    }

    return this.openFreshSession();
  }

  async setModel(modelId: string): Promise<AcpClientSnapshot> {
    const session = await this.ensureActiveSession();
    await this.sendRequest(
      "session/set_model",
      {
        sessionId: session.sessionId,
        modelId,
      },
      15_000,
    );

    if (this.lastSession?.models) {
      this.lastSession = {
        ...this.lastSession,
        models: {
          ...this.lastSession.models,
          currentModelId: modelId,
        },
      };
    }
    this.emitState();
    return this.getSnapshot();
  }

  async setMode(modeId: string): Promise<AcpClientSnapshot> {
    const session = await this.ensureActiveSession();
    await this.sendRequest(
      "session/set_mode",
      {
        sessionId: session.sessionId,
        modeId,
      },
      15_000,
    );

    if (this.lastSession?.modes) {
      this.lastSession = {
        ...this.lastSession,
        modes: {
          ...this.lastSession.modes,
          currentModeId: modeId,
        },
      };
    }
    this.emitState();
    return this.getSnapshot();
  }

  async setConfigOption(configId: string, value: string): Promise<AcpClientSnapshot> {
    const session = await this.ensureActiveSession();
    const res = (await this.sendRequest(
      "session/set_config_option",
      {
        sessionId: session.sessionId,
        configId,
        value,
      },
      15_000,
    )) as { configOptions?: AcpConfigOption[] } | undefined;

    if (this.lastSession && res?.configOptions) {
      this.applyConfigOptionsUpdate(res.configOptions);
    }
    this.emitState();
    return this.getSnapshot();
  }

  getAvailableModels(): AcpModelOption[] {
    return this.lastSession?.models?.availableModels ?? [];
  }

  getBaseModelOptions(): Array<{ value: string; name: string }> {
    const modelOpt = this.lastSession?.configOptions?.find((opt) => opt.id === "model");
    return modelOpt?.options.map((o) => ({ value: o.value, name: o.name })) ?? [];
  }

  getCurrentModelId(): string | null {
    return this.lastSession?.models?.currentModelId ?? null;
  }

  async ensureAuthenticatedSession(): Promise<SessionNewResult> {
    if (this.processStatus !== "connected") {
      throw new Error("ACP server is not connected");
    }
    if (this.authStatus !== "authenticated" && !this.lastSession?.sessionId) {
      throw new Error("ACP server is not authenticated. Complete Google OAuth login first.");
    }
    return this.ensureActiveSession();
  }

  /**
   * Executes a stateless API prompt on an isolated ACP session without clobbering
   * the UI's primary session state, streaming text/thought chunks to handlers.
   */
  async runPrompt(options: AcpRunPromptOptions): Promise<AcpPromptResult> {
    if (this.processStatus !== "connected") {
      throw new Error("ACP server is not connected");
    }
    if (this.authStatus !== "authenticated") {
      throw new Error("ACP server is not authenticated. Complete login in GraviToKey UI first.");
    }

    const sandboxCwd = options.cwd || this.ensureApiSandboxDir();
    const newSessionParams: Record<string, unknown> = {
      cwd: sandboxCwd,
      mcpServers: [],
    };
    if (options.systemPrompt?.trim()) {
      newSessionParams._meta = {
        antigravity: {
          systemPrompt: {
            append: options.systemPrompt.trim(),
          },
        },
      };
    }

    const session = (await this.sendRequest("session/new", newSessionParams, 20_000)) as SessionNewResult;
    const sessionId = session.sessionId;
    let resolvedModelId = session.models?.currentModelId || options.modelId || "default";

    // Seed lastSession if it wasn't populated yet
    if (!this.lastSession) {
      this.lastSession = session;
      if (session._meta?.antigravity?.tier) {
        this.tier = session._meta.antigravity.tier;
      }
      this.emitState();
    }

    let closed = false;
    const closeSession = () => {
      if (closed) return;
      closed = true;
      this.sessionListeners.delete(sessionId);
      this.sendRequest("session/close", { sessionId }, 5_000).catch(() => {});
    };

    const onAbort = () => {
      this.sendNotification("session/cancel", { sessionId });
      closeSession();
    };

    if (options.signal?.aborted) {
      closeSession();
      throw new Error("Request aborted");
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      if (options.modelId && options.modelId !== session.models?.currentModelId) {
        await this.sendRequest(
          "session/set_model",
          { sessionId, modelId: options.modelId },
          15_000,
        );
        resolvedModelId = options.modelId;
      }

      options.handlers?.onSessionReady?.(sessionId, resolvedModelId);

      let text = "";
      let thoughtText = "";

      this.sessionListeners.set(sessionId, (update) => {
        const updateType = update.sessionUpdate;
        const content = update.content as { type?: string; text?: string } | undefined;
        if (updateType === "agent_message_chunk" && content?.type === "text" && typeof content.text === "string") {
          text += content.text;
          options.handlers?.onTextChunk?.(content.text);
        } else if (
          updateType === "agent_thought_chunk" &&
          content?.type === "text" &&
          typeof content.text === "string"
        ) {
          thoughtText += content.text;
          options.handlers?.onThoughtChunk?.(content.text);
        }
      });

      const promptResult = (await this.sendRequest(
        "session/prompt",
        {
          sessionId,
          prompt: options.prompt,
        },
        options.timeoutMs ?? 5 * 60_000,
      )) as {
        stopReason?: string;
        usage?: Partial<AcpPromptUsage>;
      };

      const hasUsage = Boolean(promptResult?.usage && typeof promptResult.usage.totalTokens === "number");
      if (!hasUsage && /^⚠\s*Verification Required\b/i.test(text.trim())) {
        throw new AcpUpstreamError(
          403,
          "Upstream Antigravity account requires verification (Verification Required). Complete verification in your Google/Antigravity session.",
        );
      }

      const usage: AcpPromptUsage = {
        inputTokens: promptResult?.usage?.inputTokens ?? 0,
        outputTokens: promptResult?.usage?.outputTokens ?? 0,
        cachedReadTokens: promptResult?.usage?.cachedReadTokens ?? 0,
        cachedWriteTokens: promptResult?.usage?.cachedWriteTokens ?? 0,
        thoughtTokens: promptResult?.usage?.thoughtTokens ?? 0,
        totalTokens: promptResult?.usage?.totalTokens ?? 0,
      };

      return {
        sessionId,
        modelId: resolvedModelId,
        text,
        thoughtText,
        stopReason: promptResult?.stopReason || "end_turn",
        usage,
      };
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      closeSession();
    }
  }

  private ensureApiSandboxDir(): string {
    const dir = path.join(os.tmpdir(), "gravitokey-api-sandbox");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private async ensureActiveSession(): Promise<SessionNewResult> {
    if (this.processStatus !== "connected") {
      throw new Error("ACP server is not connected");
    }
    if (this.lastSession?.sessionId) {
      return this.lastSession;
    }
    return this.openFreshSession();
  }

  private async openFreshSession(): Promise<SessionNewResult> {
    if (this.sessionOpeningPromise) {
      return this.sessionOpeningPromise;
    }
    this.sessionOpeningPromise = this.performOpenFreshSession().finally(() => {
      this.sessionOpeningPromise = null;
    });
    return this.sessionOpeningPromise;
  }

  private async performOpenFreshSession(): Promise<SessionNewResult> {
    const previousSessionId = this.lastSession?.sessionId;
    if (previousSessionId) {
      this.sendRequest("session/close", { sessionId: previousSessionId }, 5_000).catch(() => {});
    }

    const session = (await this.sendRequest(
      "session/new",
      {
        cwd: this.config.cwd,
        mcpServers: [],
      },
      20_000,
    )) as SessionNewResult;

    this.lastSession = session;
    this.authStatus = "authenticated";
    if (session._meta?.antigravity?.tier) {
      this.tier = session._meta.antigravity.tier;
    }
    this.emitState();
    return session;
  }

  private applyConfigOptionsUpdate(configOptions: AcpConfigOption[]): void {
    if (!this.lastSession) return;
    let updatedModels = this.lastSession.models;
    let updatedModes = this.lastSession.modes;

    const modelOpt = configOptions.find((o) => o.id === "model");
    const thoughtOpt = configOptions.find((o) => o.id === "thought_level");
    const modeOpt = configOptions.find((o) => o.id === "mode");

    if (updatedModels && modelOpt) {
      const candidateWithThought = thoughtOpt
        ? `${modelOpt.currentValue}-${thoughtOpt.currentValue}`
        : modelOpt.currentValue;
      const matched =
        updatedModels.availableModels.find((m) => m.modelId === candidateWithThought) ??
        updatedModels.availableModels.find((m) => m.modelId === modelOpt.currentValue) ??
        updatedModels.availableModels.find((m) => m.modelId.startsWith(`${modelOpt.currentValue}-`));
      if (matched) {
        updatedModels = {
          ...updatedModels,
          currentModelId: matched.modelId,
        };
      }
    }

    if (updatedModes && modeOpt) {
      updatedModes = {
        ...updatedModes,
        currentModeId: modeOpt.currentValue,
      };
    }

    this.lastSession = {
      ...this.lastSession,
      models: updatedModels,
      modes: updatedModes,
      configOptions,
    };
  }

  private buildCliArgs(): string[] {
    const args = ["acp", "--stdio"];
    if (this.config.geminiDir?.trim()) {
      args.push("--gemini-dir", this.config.geminiDir.trim());
    }
    if (this.config.appDataDir?.trim()) {
      args.push("--app-data-dir", this.config.appDataDir.trim());
    }
    return args;
  }

  private buildChildEnv(browserCommand: string | null): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    // Remove host/IDE/SSH variables so agy acp runs cleanly and allows local browser OAuth
    for (const key of Object.keys(env)) {
      if (
        key.startsWith("ANTIGRAVITY_") ||
        key.startsWith("SSH_") ||
        key.startsWith("T3") ||
        key === "BROWSER"
      ) {
        delete env[key];
      }
    }
    if (browserCommand) {
      env.BROWSER = browserCommand;
    }
    return env;
  }

  private cleanupProcessResources(): void {
    if (this.browserShim) {
      this.browserShim.cleanup();
      this.browserShim = null;
    }
  }

  private sendNotification(method: string, params: unknown): void {
    const child = this.child;
    if (!child || !child.stdin.writable) return;
    const payload = {
      jsonrpc: "2.0" as const,
      method,
      params,
    };
    this.addWire("outbound", `-> notify ${method}`, payload);
    child.stdin.write(`${JSON.stringify(payload)}\n`, "utf8");
  }

  private sendRequest(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.child;
    if (!child || !child.stdin.writable) {
      return Promise.reject(new Error("ACP process is not running"));
    }

    const id = this.nextRequestId++;
    const payload = {
      jsonrpc: "2.0" as const,
      id,
      method,
      params,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);

      this.pending.set(id, { method, resolve, reject, timer });

      const encoded = `${JSON.stringify(payload)}\n`;
      this.addWire("outbound", `-> ${method} (#${id})`, payload);
      child.stdin.write(encoded, "utf8");
    });
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk;
    const lines = this.stdoutBuffer.split(/\r?\n/);
    this.stdoutBuffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(line) as JsonRpcMessage;
      } catch {
        this.addWire("stderr", `Unparseable stdout: ${line}`, { raw: line });
        continue;
      }

      this.handleJsonRpcMessage(msg);
    }
  }

  private handleJsonRpcMessage(msg: JsonRpcMessage): void {
    if ("id" in msg && msg.id !== null && !("method" in msg)) {
      const resp = msg as JsonRpcResponse;
      const numericId = typeof resp.id === "number" ? resp.id : Number(resp.id);
      const pending = this.pending.get(numericId);
      const label = pending ? `<- ${pending.method} (#${resp.id})` : `<- response (#${resp.id})`;
      this.addWire("inbound", label, resp);

      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(numericId);

      if (resp.error) {
        pending.reject(new AcpRpcError(resp.error.code, resp.error.message, resp.error.data));
      } else {
        pending.resolve(resp.result);
      }
      return;
    }

    if ("method" in msg && "id" in msg && msg.id !== undefined) {
      // Server-initiated RPC request (respond gracefully so ACP server doesn't block)
      this.addWire("inbound", `<- request: ${msg.method} (#${msg.id})`, msg);
      const reply: JsonRpcResponse =
        msg.method === "session/request_permission"
          ? {
              jsonrpc: "2.0",
              id: msg.id,
              result: { outcome: { outcome: "cancelled" } },
            }
          : {
              jsonrpc: "2.0",
              id: msg.id,
              error: {
                code: -32601,
                message: `Client does not handle "${msg.method}" in gateway mode`,
              },
            };
      if (this.child?.stdin.writable) {
        this.addWire("outbound", `-> reply (#${msg.id})`, reply);
        this.child.stdin.write(`${JSON.stringify(reply)}\n`, "utf8");
      }
      return;
    }

    if ("method" in msg) {
      this.addWire("inbound", `<- notification: ${msg.method}`, msg);
      this.handleNotification(msg as JsonRpcNotification);
    }
  }

  private handleNotification(msg: JsonRpcNotification): void {
    if (msg.method !== "session/update" || !msg.params || typeof msg.params !== "object") {
      return;
    }
    const params = msg.params as {
      sessionId?: string;
      update?: {
        sessionUpdate?: string;
        currentModeId?: string;
        configOptions?: AcpConfigOption[];
        [key: string]: unknown;
      };
    };

    if (params.sessionId && params.update) {
      const listener = this.sessionListeners.get(params.sessionId);
      if (listener) {
        listener(params.update);
      }
    }

    if (!this.lastSession || params.sessionId !== this.lastSession.sessionId || !params.update) {
      return;
    }

    if (params.update.sessionUpdate === "current_mode_update" && params.update.currentModeId) {
      if (this.lastSession.modes) {
        this.lastSession = {
          ...this.lastSession,
          modes: {
            ...this.lastSession.modes,
            currentModeId: params.update.currentModeId,
          },
        };
        this.emitState();
      }
    } else if (
      params.update.sessionUpdate === "config_option_update" &&
      Array.isArray(params.update.configOptions)
    ) {
      this.applyConfigOptionsUpdate(params.update.configOptions);
      this.emitState();
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  private addWire(direction: AcpWireEntry["direction"], summary: string, payload: unknown): void {
    const entry: AcpWireEntry = {
      id: `wire-${++this.wireSeq}`,
      timestamp: new Date().toISOString(),
      direction,
      summary,
      payload,
    };
    this.wireHistory.push(entry);
    if (this.wireHistory.length > MAX_WIRE_ENTRIES) {
      this.wireHistory.shift();
    }
    this.emit("wire", entry);
  }

  private emitState(): void {
    this.emit("state", this.getSnapshot());
  }
}

export function pickPrimaryOAuthMethod(methods: AcpAuthMethod[]): AcpAuthMethod | undefined {
  return methods.find((m) => m.id === "oauth-personal") ?? methods[0];
}
