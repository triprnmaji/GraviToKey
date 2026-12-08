import type { GraviToKeyAcpClient } from "../acp/client.js";
import type { AcpModelOption } from "../acp/types.js";
import type { GatewaySettings } from "./keyStore.js";

export interface OpenAiModelObject {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  display_name?: string;
}

const KNOWN_ALIASES: Array<{ pattern: RegExp; candidates: string[] }> = [
  {
    pattern: /^(claude-sonnet|claude-3-5-sonnet|claude-3-7-sonnet|claude-4-sonnet|claude-sonnet-4)/i,
    candidates: ["claude-sonnet-5-5-high", "claude-sonnet-5-5-medium", "claude-sonnet-5-5-low"],
  },
  {
    pattern: /^(claude-opus|claude-3-opus|claude-4-opus|claude-opus-4)/i,
    candidates: ["claude-opus-5-5-high", "claude-opus-5-5-medium", "claude-opus-5-5-low"],
  },
  {
    pattern: /^(claude-haiku|claude-3-5-haiku|claude-3-haiku)/i,
    candidates: ["claude-sonnet-5-5-low", "gemini-4-carbon-low"],
  },
  {
    pattern: /^(gemini-.*flash|gpt-4o-mini|gpt-4\.1-mini|gpt-4\.1-nano|o4-mini)/i,
    candidates: ["gemini-4-carbon-medium", "gemini-4-carbon-low", "gemini-4-neon-low"],
  },
  {
    pattern: /^(gemini-.*pro|gpt-4o|gpt-4\.1|gpt-5|o1|o3)/i,
    candidates: ["gemini-4-neon-high", "gemini-4-hydrogen-high", "gemini-4-neon-medium"],
  },
];

export function listOpenAiModels(acpClient: GraviToKeyAcpClient): OpenAiModelObject[] {
  const created = Math.floor(Date.now() / 1000);
  const models: AcpModelOption[] = acpClient.getAvailableModels();
  const baseOptions = acpClient.getBaseModelOptions();

  const seen = new Set<string>();
  const result: OpenAiModelObject[] = [];

  for (const m of models) {
    if (seen.has(m.modelId)) continue;
    seen.add(m.modelId);
    result.push({
      id: m.modelId,
      object: "model",
      created,
      owned_by: m.modelId.startsWith("claude-") ? "anthropic" : "google",
      display_name: m.name,
    });
  }

  for (const base of baseOptions) {
    if (seen.has(base.value)) continue;
    seen.add(base.value);
    result.push({
      id: base.value,
      object: "model",
      created,
      owned_by: base.value.startsWith("claude-") ? "anthropic" : "google",
      display_name: base.name,
    });
  }

  return result;
}

export function resolveAcpModelId(
  acpClient: GraviToKeyAcpClient,
  settings: GatewaySettings,
  requestedModel?: string,
  reasoningEffort?: string,
): string {
  const available = acpClient.getAvailableModels();
  const availableIds = new Set(available.map((m) => m.modelId));
  const fallbackModel =
    (settings.defaultModelId && availableIds.has(settings.defaultModelId)
      ? settings.defaultModelId
      : null) ||
    acpClient.getCurrentModelId() ||
    available[0]?.modelId ||
    "gemini-4-neon-high";

  const trimmed = requestedModel?.trim() || "";
  if (!trimmed || trimmed === "default" || trimmed === "auto") {
    return fallbackModel;
  }

  // Exact match
  if (availableIds.has(trimmed)) {
    return trimmed;
  }

  // Base model + reasoning_effort (e.g., "claude-sonnet-5-5" + "low")
  const effort = normalizeEffort(reasoningEffort);
  if (effort && availableIds.has(`${trimmed}-${effort}`)) {
    return `${trimmed}-${effort}`;
  }

  // Base model without effort -> prefer -high, -medium, or first prefix match
  for (const suffix of ["high", "medium", "low", "xhigh"]) {
    if (availableIds.has(`${trimmed}-${suffix}`)) {
      return `${trimmed}-${suffix}`;
    }
  }
  const prefixMatch = available.find((m) => m.modelId.startsWith(`${trimmed}-`));
  if (prefixMatch) {
    return prefixMatch.modelId;
  }

  // Known external model aliases (e.g., gpt-4o, claude-3-5-sonnet, etc.)
  for (const alias of KNOWN_ALIASES) {
    if (alias.pattern.test(trimmed)) {
      for (const candidate of alias.candidates) {
        if (availableIds.has(candidate)) {
          return candidate;
        }
      }
    }
  }

  if (settings.fallbackUnknownModel) {
    return fallbackModel;
  }

  const supportedList = available.map((m) => m.modelId).join(", ");
  throw new ModelNotFoundError(
    `Model "${trimmed}" is not available. Supported models: ${supportedList || "none"}`,
  );
}

function normalizeEffort(effort?: string): string | null {
  if (!effort) return null;
  const lower = effort.trim().toLowerCase();
  if (lower === "low" || lower === "medium" || lower === "high" || lower === "xhigh") {
    return lower;
  }
  if (lower === "minimal") return "low";
  if (lower === "max") return "xhigh";
  return null;
}

export class ModelNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelNotFoundError";
  }
}
