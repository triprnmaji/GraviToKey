import crypto from "node:crypto";
import type { AcpPromptContentBlock } from "../acp/types.js";

export interface NormalizedToolDef {
  name: string;
  description?: string;
  parameters?: unknown;
}

export interface NormalizedToolCall {
  id: string;
  name: string;
  argumentsObj: Record<string, unknown>;
  argumentsJson: string;
}

export interface OpenAiMessageInput {
  role: string;
  content?: unknown;
  name?: string;
  tool_calls?: Array<{
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>;
  tool_call_id?: string;
}

export interface AnthropicMessageInput {
  role: string;
  content: unknown;
}

export interface AdaptedPromptPayload {
  systemPrompt: string;
  prompt: AcpPromptContentBlock[];
  hasTools: boolean;
}

const TOOL_CALL_OPEN = "<gravitokey_tool_calls>";
const TOOL_CALL_CLOSE = "</gravitokey_tool_calls>";

const STATELESS_GATEWAY_PREAMBLE = [
  "You are operating through GraviToKey as a stateless API model endpoint.",
  "Do NOT invoke any built-in IDE, workspace, filesystem, terminal, or browser tools.",
  "Answer directly using only the conversation messages and tools explicitly provided in this request.",
].join(" ");

function buildToolInstructions(
  tools: NormalizedToolDef[],
  toolChoice?: unknown,
): string {
  const serializedTools = tools.map((t) => ({
    name: t.name,
    description: t.description || "",
    parameters: t.parameters ?? { type: "object", properties: {} },
  }));

  let choiceHint =
    "Call a tool only when needed to answer the user, otherwise respond directly.";
  if (toolChoice === "none") {
    choiceHint = "Do NOT call any tools. Respond directly in plain text.";
  } else if (toolChoice === "required" || (typeof toolChoice === "object" && toolChoice !== null)) {
    choiceHint = `You MUST call an appropriate tool from the list. Tool choice constraint: ${JSON.stringify(toolChoice)}.`;
  }

  return [
    "=== CLIENT TOOLS ===",
    choiceHint,
    `Available tools (JSON schema):\n${JSON.stringify(serializedTools, null, 2)}`,
    `When calling tool(s), output ONLY a single ${TOOL_CALL_OPEN}...${TOOL_CALL_CLOSE} block containing a JSON array of objects with "name" and "arguments", for example:`,
    `${TOOL_CALL_OPEN}[{"name":"tool_name","arguments":{"arg":"value"}}]${TOOL_CALL_CLOSE}`,
    "Do NOT wrap the XML block in markdown code fences and do NOT append trailing commentary after it.",
  ].join("\n\n");
}

function buildResponseFormatInstructions(responseFormat?: unknown): string {
  if (!responseFormat || typeof responseFormat !== "object") return "";
  const rf = responseFormat as { type?: string; json_schema?: unknown };
  if (rf.type === "json_object") {
    return "Respond with a single valid JSON object only. Do not include markdown fences or extra text.";
  }
  if (rf.type === "json_schema" && rf.json_schema) {
    return `Respond with valid JSON matching this schema only (no markdown fences or extra text):\n${JSON.stringify(rf.json_schema)}`;
  }
  return "";
}

function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(url.trim());
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function extractOpenAiContentParts(content: unknown): {
  text: string;
  images: Array<{ mimeType: string; data: string }>;
} {
  if (typeof content === "string") {
    return { text: content, images: [] };
  }
  if (!Array.isArray(content)) {
    return { text: content == null ? "" : String(content), images: [] };
  }

  const textChunks: string[] = [];
  const images: Array<{ mimeType: string; data: string }> = [];

  for (const part of content) {
    if (typeof part === "string") {
      textChunks.push(part);
      continue;
    }
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    if ((p.type === "text" || p.type === "input_text" || p.type === "output_text") && typeof p.text === "string") {
      textChunks.push(p.text);
    } else if (p.type === "image_url") {
      const urlObj = p.image_url as { url?: string } | string | undefined;
      const url = typeof urlObj === "string" ? urlObj : urlObj?.url;
      if (url) {
        const parsed = parseDataUrl(url);
        if (parsed) {
          images.push(parsed);
        } else {
          textChunks.push(`[Image URL: ${url}]`);
        }
      }
    } else if (p.type === "input_image" && typeof p.image_url === "string") {
      const parsed = parseDataUrl(p.image_url);
      if (parsed) images.push(parsed);
    }
  }

  return { text: textChunks.join("\n"), images };
}

export function adaptOpenAiRequest(params: {
  messages: OpenAiMessageInput[];
  tools?: Array<{ type?: string; function?: { name?: string; description?: string; parameters?: unknown } }>;
  toolChoice?: unknown;
  responseFormat?: unknown;
}): AdaptedPromptPayload {
  const systemSections: string[] = [STATELESS_GATEWAY_PREAMBLE];
  const nonSystem: OpenAiMessageInput[] = [];

  for (const msg of params.messages) {
    if (msg.role === "system" || msg.role === "developer") {
      const { text } = extractOpenAiContentParts(msg.content);
      if (text.trim()) systemSections.push(text.trim());
    } else {
      nonSystem.push(msg);
    }
  }

  const rfHint = buildResponseFormatInstructions(params.responseFormat);
  if (rfHint) systemSections.push(rfHint);

  const normalizedTools: NormalizedToolDef[] = (params.tools ?? [])
    .filter((t) => t?.function?.name)
    .map((t) => ({
      name: t.function!.name!,
      description: t.function!.description,
      parameters: t.function!.parameters,
    }));

  const hasTools = normalizedTools.length > 0 && params.toolChoice !== "none";
  if (normalizedTools.length > 0) {
    systemSections.push(buildToolInstructions(normalizedTools, params.toolChoice));
  }

  const prompt: AcpPromptContentBlock[] = [];
  if (nonSystem.length === 1 && nonSystem[0].role === "user") {
    const { text, images } = extractOpenAiContentParts(nonSystem[0].content);
    if (text) prompt.push({ type: "text", text });
    for (const img of images) {
      prompt.push({ type: "image", mimeType: img.mimeType, data: img.data });
    }
  } else if (nonSystem.length > 0) {
    const lines: string[] = [];
    for (const msg of nonSystem) {
      const { text, images } = extractOpenAiContentParts(msg.content);
      if (msg.role === "user") {
        if (text) lines.push(`[User]\n${text}`);
      } else if (msg.role === "assistant") {
        let block = text ? `[Assistant]\n${text}` : "[Assistant]";
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
          const formattedCalls = msg.tool_calls.map((tc) => ({
            id: tc.id,
            name: tc.function?.name,
            arguments: safeJsonParse(tc.function?.arguments),
          }));
          block += `\n${TOOL_CALL_OPEN}${JSON.stringify(formattedCalls)}${TOOL_CALL_CLOSE}`;
        }
        lines.push(block);
      } else if (msg.role === "tool") {
        lines.push(`[Tool Result (${msg.tool_call_id || msg.name || "tool"})]\n${text}`);
      } else {
        lines.push(`[${msg.role}]\n${text}`);
      }

      for (const img of images) {
        prompt.push({ type: "image", mimeType: img.mimeType, data: img.data });
      }
    }
    prompt.unshift({
      type: "text",
      text: `${lines.join("\n\n")}\n\nRespond as [Assistant] to the latest message above.`,
    });
  }

  if (prompt.length === 0) {
    prompt.push({ type: "text", text: "Hello." });
  }

  return {
    systemPrompt: systemSections.join("\n\n"),
    prompt,
    hasTools,
  };
}

export function adaptAnthropicRequest(params: {
  system?: unknown;
  messages: AnthropicMessageInput[];
  tools?: Array<{ name?: string; description?: string; input_schema?: unknown }>;
  toolChoice?: unknown;
}): AdaptedPromptPayload {
  const systemSections: string[] = [STATELESS_GATEWAY_PREAMBLE];

  if (typeof params.system === "string" && params.system.trim()) {
    systemSections.push(params.system.trim());
  } else if (Array.isArray(params.system)) {
    const sysText = params.system
      .map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : ""))
      .filter(Boolean)
      .join("\n");
    if (sysText.trim()) systemSections.push(sysText.trim());
  }

  const normalizedTools: NormalizedToolDef[] = (params.tools ?? [])
    .filter((t) => t?.name)
    .map((t) => ({
      name: t.name!,
      description: t.description,
      parameters: t.input_schema,
    }));

  const hasTools = normalizedTools.length > 0;
  if (hasTools) {
    systemSections.push(buildToolInstructions(normalizedTools, params.toolChoice));
  }

  const prompt: AcpPromptContentBlock[] = [];
  const lines: string[] = [];

  for (const msg of params.messages) {
    const roleLabel = msg.role === "assistant" ? "Assistant" : "User";
    if (typeof msg.content === "string") {
      lines.push(`[${roleLabel}]\n${msg.content}`);
      continue;
    }
    if (!Array.isArray(msg.content)) continue;

    const parts: string[] = [];
    for (const block of msg.content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") {
        parts.push(b.text);
      } else if (b.type === "image" && b.source && typeof b.source === "object") {
        const src = b.source as { type?: string; media_type?: string; data?: string };
        if (src.type === "base64" && src.media_type && src.data) {
          prompt.push({ type: "image", mimeType: src.media_type, data: src.data });
        }
      } else if (b.type === "tool_use") {
        parts.push(
          `${TOOL_CALL_OPEN}${JSON.stringify([{ id: b.id, name: b.name, arguments: b.input ?? {} }])}${TOOL_CALL_CLOSE}`,
        );
      } else if (b.type === "tool_result") {
        const resultContent =
          typeof b.content === "string"
            ? b.content
            : Array.isArray(b.content)
              ? b.content
                  .map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : JSON.stringify(c)))
                  .join("\n")
              : JSON.stringify(b.content ?? "");
        parts.push(`[Tool Result (${String(b.tool_use_id || "tool")})]\n${resultContent}`);
      }
    }
    if (parts.length > 0) {
      lines.push(`[${roleLabel}]\n${parts.join("\n")}`);
    }
  }

  if (params.messages.length === 1 && params.messages[0].role === "user" && typeof params.messages[0].content === "string") {
    prompt.unshift({ type: "text", text: params.messages[0].content });
  } else if (lines.length > 0) {
    prompt.unshift({
      type: "text",
      text: `${lines.join("\n\n")}\n\nRespond as [Assistant] to the latest message above.`,
    });
  } else {
    prompt.push({ type: "text", text: "Hello." });
  }

  return {
    systemPrompt: systemSections.join("\n\n"),
    prompt,
    hasTools,
  };
}

export function extractToolCalls(rawText: string): {
  cleanText: string;
  toolCalls: NormalizedToolCall[];
} {
  const regex = new RegExp(`${TOOL_CALL_OPEN}([\\s\\S]*?)${TOOL_CALL_CLOSE}`, "g");
  const toolCalls: NormalizedToolCall[] = [];

  const cleanText = rawText
    .replace(regex, (full, inner: string) => {
      const stripped = inner
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      const parsed = safeJsonParse(stripped);
      const items = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? [parsed] : [];
      const extractedForBlock: NormalizedToolCall[] = [];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const rec = item as { name?: unknown; arguments?: unknown; input?: unknown };
        if (typeof rec.name !== "string" || !rec.name.trim()) continue;
        const argsRaw = rec.arguments ?? rec.input ?? {};
        const argsObj =
          typeof argsRaw === "string"
            ? (safeJsonParse(argsRaw) as Record<string, unknown>) || {}
            : argsRaw && typeof argsRaw === "object"
              ? (argsRaw as Record<string, unknown>)
              : {};
        extractedForBlock.push({
          id: `call_${crypto.randomBytes(10).toString("hex")}`,
          name: rec.name.trim(),
          argumentsObj: argsObj,
          argumentsJson: JSON.stringify(argsObj),
        });
      }
      if (extractedForBlock.length === 0) {
        return full;
      }
      toolCalls.push(...extractedForBlock);
      return "";
    })
    .trim();

  return { cleanText, toolCalls };
}

/**
 * Buffers only potential `<gravitokey_tool_calls>` prefixes during streaming
 * so normal text streams immediately while tool calls don't leak raw tags.
 */
export class ToolTagStreamFilter {
  private buffer = "";
  private insideTag = false;

  push(chunk: string): string {
    this.buffer += chunk;
    if (this.insideTag) {
      return "";
    }

    const tagIdx = this.buffer.indexOf(TOOL_CALL_OPEN);
    if (tagIdx !== -1) {
      const emitBefore = this.buffer.slice(0, tagIdx);
      this.buffer = this.buffer.slice(tagIdx);
      this.insideTag = true;
      return emitBefore;
    }

    // Hold back any trailing partial match of `<gravitokey_tool_calls>`
    const maxPartial = Math.min(this.buffer.length, TOOL_CALL_OPEN.length - 1);
    for (let len = maxPartial; len > 0; len--) {
      if (TOOL_CALL_OPEN.startsWith(this.buffer.slice(-len))) {
        const safe = this.buffer.slice(0, -len);
        this.buffer = this.buffer.slice(-len);
        return safe;
      }
    }

    const out = this.buffer;
    this.buffer = "";
    return out;
  }

  finish(): { trailingText: string; toolCalls: NormalizedToolCall[] } {
    if (!this.buffer) {
      return { trailingText: "", toolCalls: [] };
    }
    if (this.insideTag || this.buffer.includes(TOOL_CALL_OPEN)) {
      const { cleanText, toolCalls } = extractToolCalls(this.buffer);
      this.buffer = "";
      return { trailingText: cleanText, toolCalls };
    }
    const out = this.buffer;
    this.buffer = "";
    return { trailingText: out, toolCalls: [] };
  }
}

function safeJsonParse(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
