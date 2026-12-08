export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string;
}

export interface AntigravityTierInfo {
  id: string;
  name: string;
  upgradeUri?: string;
}

export interface InitializeResult {
  protocolVersion: number;
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: Record<string, boolean>;
    sessionCapabilities?: Record<string, unknown>;
    auth?: {
      logout?: Record<string, unknown>;
    };
    _meta?: Record<string, unknown>;
  };
  agentInfo?: {
    name: string;
    version: string;
  };
  authMethods?: AcpAuthMethod[];
}

export interface AuthenticateResult {
  _meta?: {
    antigravity?: {
      tier?: AntigravityTierInfo;
    };
    [key: string]: unknown;
  };
}

export interface AcpModelOption {
  modelId: string;
  name: string;
}

export interface AcpModeOption {
  id: string;
  name: string;
  description?: string;
}

export interface AcpConfigOptionChoice {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category?: string;
  type: string;
  currentValue: string;
  options: AcpConfigOptionChoice[];
}

export interface SessionNewResult {
  sessionId: string;
  models?: {
    availableModels: AcpModelOption[];
    currentModelId: string;
  };
  modes?: {
    currentModeId: string;
    availableModes: AcpModeOption[];
  };
  configOptions?: AcpConfigOption[];
  _meta?: {
    antigravity?: {
      tier?: AntigravityTierInfo;
    };
    [key: string]: unknown;
  };
}

export type ProcessStatus = "stopped" | "starting" | "connected" | "error";
export type AuthStatus =
  | "unknown"
  | "unauthenticated"
  | "authenticating"
  | "authenticated"
  | "error";

export interface AcpWireEntry {
  id: string;
  timestamp: string;
  direction: "outbound" | "inbound" | "stderr" | "system";
  summary: string;
  payload: unknown;
}

export interface AcpConfig {
  binaryPath: string;
  cwd: string;
  geminiDir?: string;
  appDataDir?: string;
}

export interface AcpClientSnapshot {
  processStatus: ProcessStatus;
  authStatus: AuthStatus;
  agyInstalled: boolean;
  agyInstalling: boolean;
  platform: NodeJS.Platform;
  config: AcpConfig;
  pid: number | null;
  lastError: string | null;
  oauthUrl: string | null;
  initializeResult: InitializeResult | null;
  authMethods: AcpAuthMethod[];
  activeAuthMethodId: string | null;
  tier: AntigravityTierInfo | null;
  lastSession: SessionNewResult | null;
}

export type AcpPromptContentBlock =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "image";
      mimeType: string;
      data: string;
    };

export interface AcpPromptUsage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens: number;
}

export interface AcpPromptHandlers {
  onSessionReady?: (sessionId: string, modelId: string) => void;
  onTextChunk?: (text: string) => void;
  onThoughtChunk?: (text: string) => void;
}

export interface AcpRunPromptOptions {
  modelId?: string;
  systemPrompt?: string;
  prompt: AcpPromptContentBlock[];
  cwd?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  handlers?: AcpPromptHandlers;
}

export interface AcpPromptResult {
  sessionId: string;
  modelId: string;
  text: string;
  thoughtText: string;
  stopReason: string;
  usage: AcpPromptUsage;
}
