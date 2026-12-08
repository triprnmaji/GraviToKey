import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

export interface ApiKeyRecord {
  id: string;
  name: string;
  key: string;
  enabled: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  requestCount: number;
  totalTokens: number;
}

export interface GatewaySettings {
  requireApiKey: boolean;
  fallbackUnknownModel: boolean;
  defaultModelId: string;
  includeReasoningInContent: boolean;
}

export interface ApiRequestLogEntry {
  id: string;
  timestamp: string;
  endpoint: string;
  keyName: string;
  requestedModel: string;
  resolvedModel: string;
  stream: boolean;
  status: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
}

export interface GatewaySnapshot {
  keys: ApiKeyRecord[];
  settings: GatewaySettings;
  recentLogs: ApiRequestLogEntry[];
  stats: {
    totalRequests: number;
    totalTokens: number;
  };
}

interface PersistedGatewayData {
  keys: ApiKeyRecord[];
  settings: GatewaySettings;
  stats: {
    totalRequests: number;
    totalTokens: number;
  };
}

const DEFAULT_SETTINGS: GatewaySettings = {
  requireApiKey: true,
  fallbackUnknownModel: true,
  defaultModelId: "",
  includeReasoningInContent: false,
};

const MAX_REQUEST_LOGS = 80;

function generateApiKeyToken(): string {
  return `gtk-${crypto.randomBytes(24).toString("base64url")}`;
}

export class ApiKeyStore extends EventEmitter {
  private readonly filePath: string;
  private data: PersistedGatewayData;
  private recentLogs: ApiRequestLogEntry[] = [];
  private logSeq = 0;

  constructor(storageDir: string) {
    super();
    this.filePath = path.join(storageDir, "gateway.json");
    this.data = this.loadFromDisk();
    if (this.data.keys.length === 0) {
      this.createKey("Default Key");
    }
  }

  getSnapshot(): GatewaySnapshot {
    return {
      keys: this.data.keys.map((k) => ({ ...k })),
      settings: { ...this.data.settings },
      recentLogs: [...this.recentLogs],
      stats: { ...this.data.stats },
    };
  }

  getSettings(): GatewaySettings {
    return { ...this.data.settings };
  }

  updateSettings(partial: Partial<GatewaySettings>): GatewaySettings {
    this.data.settings = {
      ...this.data.settings,
      ...partial,
    };
    this.saveToDisk();
    this.emitUpdated();
    return this.getSettings();
  }

  createKey(rawName?: string): ApiKeyRecord {
    const name = (rawName?.trim() || `Key ${this.data.keys.length + 1}`).slice(0, 64);
    const record: ApiKeyRecord = {
      id: crypto.randomUUID(),
      name,
      key: generateApiKeyToken(),
      enabled: true,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      requestCount: 0,
      totalTokens: 0,
    };
    this.data.keys.unshift(record);
    this.saveToDisk();
    this.emitUpdated();
    return { ...record };
  }

  updateKey(id: string, patch: { name?: string; enabled?: boolean }): ApiKeyRecord | null {
    const target = this.data.keys.find((k) => k.id === id);
    if (!target) return null;
    if (typeof patch.name === "string" && patch.name.trim()) {
      target.name = patch.name.trim().slice(0, 64);
    }
    if (typeof patch.enabled === "boolean") {
      target.enabled = patch.enabled;
    }
    this.saveToDisk();
    this.emitUpdated();
    return { ...target };
  }

  regenerateKey(id: string): ApiKeyRecord | null {
    const target = this.data.keys.find((k) => k.id === id);
    if (!target) return null;
    target.key = generateApiKeyToken();
    this.saveToDisk();
    this.emitUpdated();
    return { ...target };
  }

  deleteKey(id: string): boolean {
    const before = this.data.keys.length;
    this.data.keys = this.data.keys.filter((k) => k.id !== id);
    if (this.data.keys.length === before) return false;
    this.saveToDisk();
    this.emitUpdated();
    return true;
  }

  validateToken(token: string | null | undefined): ApiKeyRecord | null {
    if (!token) return null;
    const trimmed = token.trim();
    if (!trimmed) return null;

    const envKey = process.env.GRAVITOKEY_API_KEY?.trim();
    if (envKey && safeStringEqual(trimmed, envKey)) {
      return {
        id: "env",
        name: "GRAVITOKEY_API_KEY",
        key: envKey,
        enabled: true,
        createdAt: new Date(0).toISOString(),
        lastUsedAt: null,
        requestCount: 0,
        totalTokens: 0,
      };
    }

    for (const record of this.data.keys) {
      if (record.enabled && safeStringEqual(trimmed, record.key)) {
        return { ...record };
      }
    }
    return null;
  }

  recordRequest(
    keyId: string | null,
    entry: Omit<ApiRequestLogEntry, "id" | "timestamp">,
  ): void {
    const now = new Date().toISOString();
    const total = (entry.inputTokens || 0) + (entry.outputTokens || 0);

    this.data.stats.totalRequests += 1;
    this.data.stats.totalTokens += total;

    if (keyId && keyId !== "env") {
      const record = this.data.keys.find((k) => k.id === keyId);
      if (record) {
        record.lastUsedAt = now;
        record.requestCount += 1;
        record.totalTokens += total;
      }
    }

    this.recentLogs.unshift({
      id: `api-${++this.logSeq}`,
      timestamp: now,
      ...entry,
    });
    if (this.recentLogs.length > MAX_REQUEST_LOGS) {
      this.recentLogs.length = MAX_REQUEST_LOGS;
    }

    this.saveToDisk();
    this.emitUpdated();
  }

  clearLogs(): void {
    this.recentLogs = [];
    this.emitUpdated();
  }

  private loadFromDisk(): PersistedGatewayData {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<PersistedGatewayData>;
        return {
          keys: Array.isArray(parsed.keys) ? parsed.keys : [],
          settings: {
            ...DEFAULT_SETTINGS,
            ...(parsed.settings ?? {}),
          },
          stats: {
            totalRequests: parsed.stats?.totalRequests ?? 0,
            totalTokens: parsed.stats?.totalTokens ?? 0,
          },
        };
      }
    } catch {
      // Fall back to fresh store if corrupted
    }
    return {
      keys: [],
      settings: { ...DEFAULT_SETTINGS },
      stats: { totalRequests: 0, totalTokens: 0 },
    };
  }

  private saveToDisk(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmpPath, this.filePath);
  }

  private emitUpdated(): void {
    this.emit("updated", this.getSnapshot());
  }
}

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
