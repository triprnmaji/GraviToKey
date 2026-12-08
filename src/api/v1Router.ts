import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AcpUpstreamError, type GraviToKeyAcpClient } from "../acp/client.js";
import type { ApiKeyRecord, ApiKeyStore } from "./keyStore.js";
import { listOpenAiModels, ModelNotFoundError, resolveAcpModelId } from "./modelResolver.js";
import {
  adaptAnthropicRequest,
  adaptOpenAiRequest,
  extractToolCalls,
  ToolTagStreamFilter,
  type AnthropicMessageInput,
  type NormalizedToolCall,
  type OpenAiMessageInput,
} from "./promptAdapter.js";

export interface V1RouterDeps {
  acpClient: GraviToKeyAcpClient;
  keyStore: ApiKeyStore;
  readJsonBody: <T = Record<string, unknown>>(req: IncomingMessage) => Promise<T>;
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  res.setHeader(
    "access-control-allow-headers",
    "authorization, content-type, x-api-key, x-goog-api-key, anthropic-version, anthropic-beta, x-stainless-os, x-stainless-lang, x-stainless-package-version, x-stainless-runtime, x-stainless-runtime-version, x-stainless-arch",
  );
  res.setHeader("access-control-max-age", "86400");
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  setCorsHeaders(res);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function sendOpenAiError(
  res: ServerResponse,
  statusCode: number,
  message: string,
  type = "invalid_request_error",
  code: string | null = null,
): void {
  sendJson(res, statusCode, {
    error: {
      message,
      type,
      param: null,
      code,
    },
  });
}

function sendAnthropicError(
  res: ServerResponse,
  statusCode: number,
  message: string,
  type = "invalid_request_error",
): void {
  sendJson(res, statusCode, {
    type: "error",
    error: {
      type,
      message,
    },
  });
}

function extractBearerToken(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.trim()) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match) return match[1].trim();
    return authHeader.trim();
  }
  const xApiKey = req.headers["x-api-key"];
  if (typeof xApiKey === "string" && xApiKey.trim()) {
    return xApiKey.trim();
  }
  const xGoogKey = req.headers["x-goog-api-key"];
  if (typeof xGoogKey === "string" && xGoogKey.trim()) {
    return xGoogKey.trim();
  }
  return null;
}

function writeSse(res: ServerResponse, data: unknown, eventName?: string): void {
  if (res.writableEnded || res.destroyed) return;
  const prefix = eventName ? `event: ${eventName}\n` : "";
  const body = typeof data === "string" ? data : JSON.stringify(data);
  res.write(`${prefix}data: ${body}\n\n`);
}

function endStreamSafely(res: ServerResponse): void {
  if (!res.writableEnded && !res.destroyed) {
    res.end();
  }
}

function createAbortControllerForRequest(req: IncomingMessage, res: ServerResponse): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onReqAborted = () => {
    controller.abort();
  };
  const onResClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  req.on("aborted", onReqAborted);
  res.on("close", onResClose);
  return {
    controller,
    cleanup: () => {
      req.off("aborted", onReqAborted);
      res.off("close", onResClose);
    },
  };
}

function getUpstreamErrorStatus(err: unknown): number {
  if (err instanceof AcpUpstreamError) return err.statusCode;
  return 500;
}

function getBodyErrorStatus(err: unknown): number {
  if (err && typeof err === "object" && "statusCode" in err && typeof (err as { statusCode: unknown }).statusCode === "number") {
    return (err as { statusCode: number }).statusCode;
  }
  return 400;
}

function normalizeV1Pathname(rawPathname: string): string | null {
  const clean = rawPathname.length > 1 ? rawPathname.replace(/\/+$/, "") : rawPathname;
  if (clean.startsWith("/v1/v1/")) {
    return `/v1/${clean.slice("/v1/v1/".length)}`;
  }
  if (clean === "/v1" || clean.startsWith("/v1/")) {
    return clean;
  }
  if (
    clean === "/models" ||
    clean.startsWith("/models/") ||
    clean === "/chat/completions" ||
    clean === "/responses" ||
    clean === "/messages" ||
    clean === "/messages/count_tokens"
  ) {
    return `/v1${clean}`;
  }
  return null;
}

export async function handleV1Request(
  req: IncomingMessage,
  res: ServerResponse,
  rawPathname: string,
  deps: V1RouterDeps,
): Promise<boolean> {
  const pathname = normalizeV1Pathname(rawPathname);
  if (!pathname) {
    return false;
  }

  const method = req.method || "GET";
  if (method === "OPTIONS") {
    setCorsHeaders(res);
    res.writeHead(204);
    res.end();
    return true;
  }

  const isAnthropicEndpoint = pathname.startsWith("/v1/messages");
  const sendErr = isAnthropicEndpoint ? sendAnthropicError : sendOpenAiError;

  // Validate API key if required
  const settings = deps.keyStore.getSettings();
  let matchedKey: ApiKeyRecord | null = null;
  const token = extractBearerToken(req);

  if (settings.requireApiKey) {
    matchedKey = deps.keyStore.validateToken(token);
    if (!matchedKey) {
      sendErr(
        res,
        401,
        "Invalid or missing API key. Copy a valid gtk-... key from the GraviToKey dashboard.",
        "authentication_error",
      );
      return true;
    }
  } else if (token) {
    matchedKey = deps.keyStore.validateToken(token);
  }

  const keyLabel = matchedKey?.name ?? (settings.requireApiKey ? "unknown" : "public-mode");
  const keyId = matchedKey?.id ?? null;

  // Ensure ACP is connected & authenticated
  const snapshot = deps.acpClient.getSnapshot();
  if (snapshot.processStatus !== "connected") {
    sendErr(res, 503, "GraviToKey ACP server is not connected. Start it in the GraviToKey UI.", "api_error");
    return true;
  }
  if (snapshot.authStatus !== "authenticated") {
    sendErr(
      res,
      401,
      "GraviToKey is not logged in yet. Open the GraviToKey UI and finish Google OAuth login first.",
      "authentication_error",
    );
    return true;
  }
  if (!snapshot.lastSession) {
    try {
      await deps.acpClient.ensureAuthenticatedSession();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendErr(res, 503, msg, "api_error");
      return true;
    }
  }

  // GET /v1/models
  if (method === "GET" && pathname === "/v1/models") {
    const models = listOpenAiModels(deps.acpClient);
    sendJson(res, 200, { object: "list", data: models });
    return true;
  }

  // GET /v1/models/:id
  if (method === "GET" && pathname.startsWith("/v1/models/")) {
    const requestedId = decodeURIComponent(pathname.slice("/v1/models/".length));
    const models = listOpenAiModels(deps.acpClient);
    const found = models.find((m) => m.id === requestedId);
    if (!found) {
      sendOpenAiError(res, 404, `Model "${requestedId}" not found`, "invalid_request_error", "model_not_found");
      return true;
    }
    sendJson(res, 200, found);
    return true;
  }

  // POST /v1/chat/completions
  if (method === "POST" && pathname === "/v1/chat/completions") {
    await handleChatCompletions(req, res, deps, keyId, keyLabel);
    return true;
  }

  // POST /v1/responses
  if (method === "POST" && pathname === "/v1/responses") {
    await handleOpenAiResponses(req, res, deps, keyId, keyLabel);
    return true;
  }

  // POST /v1/messages
  if (method === "POST" && pathname === "/v1/messages") {
    await handleAnthropicMessages(req, res, deps, keyId, keyLabel);
    return true;
  }

  // POST /v1/messages/count_tokens
  if (method === "POST" && pathname === "/v1/messages/count_tokens") {
    try {
      const body = await deps.readJsonBody<{ system?: unknown; messages?: unknown[] }>(req);
      const serialized = JSON.stringify({ system: body.system ?? "", messages: body.messages ?? [] });
      const estimatedTokens = Math.max(1, Math.ceil(serialized.length / 4));
      sendJson(res, 200, { input_tokens: estimatedTokens });
    } catch (err) {
      const status = getBodyErrorStatus(err);
      const msg = err instanceof Error ? err.message : "Invalid JSON request body";
      sendAnthropicError(res, status, msg);
    }
    return true;
  }

  sendErr(res, 404, `Unsupported endpoint: ${method} ${pathname}`);
  return true;
}

async function handleChatCompletions(
  req: IncomingMessage,
  res: ServerResponse,
  deps: V1RouterDeps,
  keyId: string | null,
  keyName: string,
): Promise<void> {
  const startedAt = Date.now();
  const settings = deps.keyStore.getSettings();

  let body: {
    model?: string;
    messages?: OpenAiMessageInput[];
    stream?: boolean;
    stream_options?: { include_usage?: boolean };
    reasoning_effort?: string;
    tools?: Array<{ type?: string; function?: { name?: string; description?: string; parameters?: unknown } }>;
    tool_choice?: unknown;
    response_format?: unknown;
  };

  try {
    body = await deps.readJsonBody(req);
  } catch (err) {
    sendOpenAiError(res, getBodyErrorStatus(err), err instanceof Error ? err.message : "Invalid JSON request body");
    return;
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    sendOpenAiError(res, 400, "`messages` must be a non-empty array");
    return;
  }

  const requestedModel = typeof body.model === "string" ? body.model : "default";
  let resolvedModel: string;
  try {
    resolvedModel = resolveAcpModelId(deps.acpClient, settings, requestedModel, body.reasoning_effort);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendOpenAiError(res, err instanceof ModelNotFoundError ? 404 : 400, msg, "invalid_request_error", "model_not_found");
    return;
  }

  const adapted = adaptOpenAiRequest({
    messages: body.messages,
    tools: body.tools,
    toolChoice: body.tool_choice,
    responseFormat: body.response_format,
  });

  const isStream = Boolean(body.stream);
  const completionId = `chatcmpl-${crypto.randomBytes(12).toString("hex")}`;
  const created = Math.floor(Date.now() / 1000);
  const { controller, cleanup } = createAbortControllerForRequest(req, res);

  if (isStream) {
    setCorsHeaders(res);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });

    const filter = adapted.hasTools ? new ToolTagStreamFilter() : null;
    let roleSent = false;
    const ensureRoleChunk = () => {
      if (roleSent) return;
      roleSent = true;
      writeSse(res, {
        id: completionId,
        object: "chat.completion.chunk",
        created,
        model: resolvedModel,
        choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
      });
    };

    try {
      const result = await deps.acpClient.runPrompt({
        modelId: resolvedModel,
        systemPrompt: adapted.systemPrompt,
        prompt: adapted.prompt,
        signal: controller.signal,
        handlers: {
          onSessionReady: () => {
            ensureRoleChunk();
          },
          onThoughtChunk: (chunk) => {
            ensureRoleChunk();
            writeSse(res, {
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: resolvedModel,
              choices: [{ index: 0, delta: { reasoning_content: chunk }, finish_reason: null }],
            });
          },
          onTextChunk: (chunk) => {
            ensureRoleChunk();
            const outText = filter ? filter.push(chunk) : chunk;
            if (outText) {
              writeSse(res, {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model: resolvedModel,
                choices: [{ index: 0, delta: { content: outText }, finish_reason: null }],
              });
            }
          },
        },
      });

      let toolCalls: NormalizedToolCall[] = [];
      if (filter) {
        const finished = filter.finish();
        if (finished.trailingText) {
          writeSse(res, {
            id: completionId,
            object: "chat.completion.chunk",
            created,
            model: resolvedModel,
            choices: [{ index: 0, delta: { content: finished.trailingText }, finish_reason: null }],
          });
        }
        toolCalls = finished.toolCalls;
      }

      if (toolCalls.length > 0) {
        writeSse(res, {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: resolvedModel,
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: toolCalls.map((tc, index) => ({
                  index,
                  id: tc.id,
                  type: "function",
                  function: { name: tc.name, arguments: tc.argumentsJson },
                })),
              },
              finish_reason: null,
            },
          ],
        });
      }

      const finishReason = toolCalls.length > 0 ? "tool_calls" : mapStopReasonToOpenAi(result.stopReason);
      writeSse(res, {
        id: completionId,
        object: "chat.completion.chunk",
        created,
        model: resolvedModel,
        choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      });

      if (body.stream_options?.include_usage !== false) {
        writeSse(res, {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: resolvedModel,
          choices: [],
          usage: formatOpenAiUsage(result.usage),
        });
      }

      writeSse(res, "[DONE]");
      endStreamSafely(res);

      deps.keyStore.recordRequest(keyId, {
        endpoint: "/v1/chat/completions",
        keyName,
        requestedModel,
        resolvedModel,
        stream: true,
        status: 200,
        durationMs: Date.now() - startedAt,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const aborted = controller.signal.aborted;
      const errStatus = aborted ? 499 : getUpstreamErrorStatus(err);
      if (!aborted) {
        writeSse(res, { error: { message: msg, type: errStatus === 403 ? "permission_error" : "api_error" } });
        writeSse(res, "[DONE]");
      }
      endStreamSafely(res);

      deps.keyStore.recordRequest(keyId, {
        endpoint: "/v1/chat/completions",
        keyName,
        requestedModel,
        resolvedModel,
        stream: true,
        status: errStatus,
        durationMs: Date.now() - startedAt,
        inputTokens: 0,
        outputTokens: 0,
        error: msg,
      });
    } finally {
      cleanup();
    }
    return;
  }

  // Non-streaming /v1/chat/completions
  try {
    const result = await deps.acpClient.runPrompt({
      modelId: resolvedModel,
      systemPrompt: adapted.systemPrompt,
      prompt: adapted.prompt,
      signal: controller.signal,
    });

    const parsed = adapted.hasTools
      ? extractToolCalls(result.text)
      : { cleanText: result.text, toolCalls: [] as NormalizedToolCall[] };

    let content: string | null = parsed.cleanText;
    if (settings.includeReasoningInContent && result.thoughtText.trim()) {
      content = `<think>\n${result.thoughtText.trim()}\n</think>\n\n${parsed.cleanText}`;
    }
    if (parsed.toolCalls.length > 0 && !content) {
      content = null;
    }

    const messagePayload: Record<string, unknown> = {
      role: "assistant",
      content,
    };
    if (result.thoughtText.trim()) {
      messagePayload.reasoning_content = result.thoughtText;
    }
    if (parsed.toolCalls.length > 0) {
      messagePayload.tool_calls = parsed.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.argumentsJson },
      }));
    }

    const finishReason =
      parsed.toolCalls.length > 0 ? "tool_calls" : mapStopReasonToOpenAi(result.stopReason);

    sendJson(res, 200, {
      id: completionId,
      object: "chat.completion",
      created,
      model: resolvedModel,
      choices: [
        {
          index: 0,
          message: messagePayload,
          finish_reason: finishReason,
        },
      ],
      usage: formatOpenAiUsage(result.usage),
    });

    deps.keyStore.recordRequest(keyId, {
      endpoint: "/v1/chat/completions",
      keyName,
      requestedModel,
      resolvedModel,
      stream: false,
      status: 200,
      durationMs: Date.now() - startedAt,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const aborted = controller.signal.aborted;
    const errStatus = aborted ? 499 : getUpstreamErrorStatus(err);
    if (!aborted && !res.writableEnded && !res.destroyed) {
      sendOpenAiError(res, errStatus, msg, errStatus === 403 ? "permission_error" : "api_error");
    }
    deps.keyStore.recordRequest(keyId, {
      endpoint: "/v1/chat/completions",
      keyName,
      requestedModel,
      resolvedModel,
      stream: false,
      status: errStatus,
      durationMs: Date.now() - startedAt,
      inputTokens: 0,
      outputTokens: 0,
      error: msg,
    });
  } finally {
    cleanup();
  }
}

async function handleOpenAiResponses(
  req: IncomingMessage,
  res: ServerResponse,
  deps: V1RouterDeps,
  keyId: string | null,
  keyName: string,
): Promise<void> {
  const startedAt = Date.now();
  const settings = deps.keyStore.getSettings();

  let body: {
    model?: string;
    instructions?: string;
    input?: unknown;
    stream?: boolean;
    reasoning?: { effort?: string };
  };
  try {
    body = await deps.readJsonBody(req);
  } catch (err) {
    sendOpenAiError(res, getBodyErrorStatus(err), err instanceof Error ? err.message : "Invalid JSON request body");
    return;
  }

  const messages: OpenAiMessageInput[] = [];
  if (typeof body.instructions === "string" && body.instructions.trim()) {
    messages.push({ role: "system", content: body.instructions.trim() });
  }
  if (typeof body.input === "string") {
    messages.push({ role: "user", content: body.input });
  } else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (typeof item === "string") {
        messages.push({ role: "user", content: item });
      } else if (item && typeof item === "object") {
        const rec = item as { role?: string; content?: unknown; text?: string };
        messages.push({
          role: rec.role || "user",
          content: rec.content ?? rec.text ?? "",
        });
      }
    }
  }
  if (messages.length === 0) {
    sendOpenAiError(res, 400, "`input` is required");
    return;
  }

  const requestedModel = typeof body.model === "string" ? body.model : "default";
  let resolvedModel: string;
  try {
    resolvedModel = resolveAcpModelId(
      deps.acpClient,
      settings,
      requestedModel,
      body.reasoning?.effort,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendOpenAiError(res, err instanceof ModelNotFoundError ? 404 : 400, msg, "invalid_request_error", "model_not_found");
    return;
  }

  const adapted = adaptOpenAiRequest({ messages });
  const responseId = `resp_${crypto.randomBytes(12).toString("hex")}`;
  const msgId = `msg_${crypto.randomBytes(10).toString("hex")}`;
  const created = Math.floor(Date.now() / 1000);
  const { controller, cleanup } = createAbortControllerForRequest(req, res);

  if (body.stream) {
    setCorsHeaders(res);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });

    writeSse(
      res,
      {
        type: "response.created",
        response: { id: responseId, object: "response", created_at: created, status: "in_progress", model: resolvedModel },
      },
      "response.created",
    );

    try {
      const result = await deps.acpClient.runPrompt({
        modelId: resolvedModel,
        systemPrompt: adapted.systemPrompt,
        prompt: adapted.prompt,
        signal: controller.signal,
        handlers: {
          onTextChunk: (delta) => {
            writeSse(
              res,
              {
                type: "response.output_text.delta",
                item_id: msgId,
                output_index: 0,
                content_index: 0,
                delta,
              },
              "response.output_text.delta",
            );
          },
        },
      });

      writeSse(
        res,
        {
          type: "response.completed",
          response: buildResponsesPayload(responseId, msgId, created, resolvedModel, result.text, result.usage),
        },
        "response.completed",
      );
      endStreamSafely(res);

      deps.keyStore.recordRequest(keyId, {
        endpoint: "/v1/responses",
        keyName,
        requestedModel,
        resolvedModel,
        stream: true,
        status: 200,
        durationMs: Date.now() - startedAt,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const aborted = controller.signal.aborted;
      if (!aborted) {
        writeSse(res, { type: "error", error: { message: msg } }, "error");
      }
      endStreamSafely(res);
      deps.keyStore.recordRequest(keyId, {
        endpoint: "/v1/responses",
        keyName,
        requestedModel,
        resolvedModel,
        stream: true,
        status: aborted ? 499 : 500,
        durationMs: Date.now() - startedAt,
        inputTokens: 0,
        outputTokens: 0,
        error: msg,
      });
    } finally {
      cleanup();
    }
    return;
  }

  try {
    const result = await deps.acpClient.runPrompt({
      modelId: resolvedModel,
      systemPrompt: adapted.systemPrompt,
      prompt: adapted.prompt,
      signal: controller.signal,
    });
    sendJson(
      res,
      200,
      buildResponsesPayload(responseId, msgId, created, resolvedModel, result.text, result.usage),
    );
    deps.keyStore.recordRequest(keyId, {
      endpoint: "/v1/responses",
      keyName,
      requestedModel,
      resolvedModel,
      stream: false,
      status: 200,
      durationMs: Date.now() - startedAt,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const aborted = controller.signal.aborted;
    const errStatus = aborted ? 499 : getUpstreamErrorStatus(err);
    if (!aborted && !res.writableEnded && !res.destroyed) {
      sendOpenAiError(res, errStatus, msg, errStatus === 403 ? "permission_error" : "api_error");
    }
    deps.keyStore.recordRequest(keyId, {
      endpoint: "/v1/responses",
      keyName,
      requestedModel,
      resolvedModel,
      stream: false,
      status: errStatus,
      durationMs: Date.now() - startedAt,
      inputTokens: 0,
      outputTokens: 0,
      error: msg,
    });
  } finally {
    cleanup();
  }
}

async function handleAnthropicMessages(
  req: IncomingMessage,
  res: ServerResponse,
  deps: V1RouterDeps,
  keyId: string | null,
  keyName: string,
): Promise<void> {
  const startedAt = Date.now();
  const settings = deps.keyStore.getSettings();

  let body: {
    model?: string;
    system?: unknown;
    messages?: AnthropicMessageInput[];
    tools?: Array<{ name?: string; description?: string; input_schema?: unknown }>;
    tool_choice?: unknown;
    stream?: boolean;
  };
  try {
    body = await deps.readJsonBody(req);
  } catch (err) {
    sendAnthropicError(res, getBodyErrorStatus(err), err instanceof Error ? err.message : "Invalid JSON request body");
    return;
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    sendAnthropicError(res, 400, "`messages` must be a non-empty array");
    return;
  }

  const requestedModel = typeof body.model === "string" ? body.model : "default";
  let resolvedModel: string;
  try {
    resolvedModel = resolveAcpModelId(deps.acpClient, settings, requestedModel);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendAnthropicError(res, err instanceof ModelNotFoundError ? 404 : 400, msg, "not_found_error");
    return;
  }

  const adapted = adaptAnthropicRequest({
    system: body.system,
    messages: body.messages,
    tools: body.tools,
    toolChoice: body.tool_choice,
  });

  const messageId = `msg_${crypto.randomBytes(12).toString("hex")}`;
  const { controller, cleanup } = createAbortControllerForRequest(req, res);

  if (body.stream) {
    setCorsHeaders(res);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });

    writeSse(
      res,
      {
        type: "message_start",
        message: {
          id: messageId,
          type: "message",
          role: "assistant",
          model: resolvedModel,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      },
      "message_start",
    );

    const filter = adapted.hasTools ? new ToolTagStreamFilter() : null;
    let nextBlockIdx = 0;
    let thinkingIdx: number | null = null;
    let textIdx: number | null = null;

    const closeThinkingBlock = () => {
      if (thinkingIdx !== null) {
        writeSse(res, { type: "content_block_stop", index: thinkingIdx }, "content_block_stop");
        thinkingIdx = null;
      }
    };
    const closeTextBlock = () => {
      if (textIdx !== null) {
        writeSse(res, { type: "content_block_stop", index: textIdx }, "content_block_stop");
        textIdx = null;
      }
    };

    try {
      const result = await deps.acpClient.runPrompt({
        modelId: resolvedModel,
        systemPrompt: adapted.systemPrompt,
        prompt: adapted.prompt,
        signal: controller.signal,
        handlers: {
          onThoughtChunk: (chunk) => {
            if (thinkingIdx === null) {
              thinkingIdx = nextBlockIdx++;
              writeSse(
                res,
                {
                  type: "content_block_start",
                  index: thinkingIdx,
                  content_block: { type: "thinking", thinking: "" },
                },
                "content_block_start",
              );
            }
            writeSse(
              res,
              {
                type: "content_block_delta",
                index: thinkingIdx,
                delta: { type: "thinking_delta", thinking: chunk },
              },
              "content_block_delta",
            );
          },
          onTextChunk: (chunk) => {
            const outText = filter ? filter.push(chunk) : chunk;
            if (!outText) return;
            closeThinkingBlock();
            if (textIdx === null) {
              textIdx = nextBlockIdx++;
              writeSse(
                res,
                {
                  type: "content_block_start",
                  index: textIdx,
                  content_block: { type: "text", text: "" },
                },
                "content_block_start",
              );
            }
            writeSse(
              res,
              {
                type: "content_block_delta",
                index: textIdx,
                delta: { type: "text_delta", text: outText },
              },
              "content_block_delta",
            );
          },
        },
      });

      let toolCalls: NormalizedToolCall[] = [];
      if (filter) {
        const finished = filter.finish();
        if (finished.trailingText) {
          closeThinkingBlock();
          if (textIdx === null) {
            textIdx = nextBlockIdx++;
            writeSse(
              res,
              {
                type: "content_block_start",
                index: textIdx,
                content_block: { type: "text", text: "" },
              },
              "content_block_start",
            );
          }
          writeSse(
            res,
            {
              type: "content_block_delta",
              index: textIdx,
              delta: { type: "text_delta", text: finished.trailingText },
            },
            "content_block_delta",
          );
        }
        toolCalls = finished.toolCalls;
      }

      closeThinkingBlock();
      closeTextBlock();

      for (const tc of toolCalls) {
        const idx = nextBlockIdx++;
        const toolId = tc.id.replace(/^call_/, "toolu_");
        writeSse(
          res,
          {
            type: "content_block_start",
            index: idx,
            content_block: { type: "tool_use", id: toolId, name: tc.name, input: {} },
          },
          "content_block_start",
        );
        writeSse(
          res,
          {
            type: "content_block_delta",
            index: idx,
            delta: { type: "input_json_delta", partial_json: tc.argumentsJson },
          },
          "content_block_delta",
        );
        writeSse(res, { type: "content_block_stop", index: idx }, "content_block_stop");
      }

      const stopReason = toolCalls.length > 0 ? "tool_use" : mapStopReasonToAnthropic(result.stopReason);
      writeSse(
        res,
        {
          type: "message_delta",
          delta: { stop_reason: stopReason, stop_sequence: null },
          usage: { output_tokens: result.usage.outputTokens },
        },
        "message_delta",
      );
      writeSse(res, { type: "message_stop" }, "message_stop");
      endStreamSafely(res);

      deps.keyStore.recordRequest(keyId, {
        endpoint: "/v1/messages",
        keyName,
        requestedModel,
        resolvedModel,
        stream: true,
        status: 200,
        durationMs: Date.now() - startedAt,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const aborted = controller.signal.aborted;
      if (!aborted) {
        writeSse(res, { type: "error", error: { type: "api_error", message: msg } }, "error");
      }
      endStreamSafely(res);
      deps.keyStore.recordRequest(keyId, {
        endpoint: "/v1/messages",
        keyName,
        requestedModel,
        resolvedModel,
        stream: true,
        status: aborted ? 499 : 500,
        durationMs: Date.now() - startedAt,
        inputTokens: 0,
        outputTokens: 0,
        error: msg,
      });
    } finally {
      cleanup();
    }
    return;
  }

  // Non-streaming /v1/messages
  try {
    const result = await deps.acpClient.runPrompt({
      modelId: resolvedModel,
      systemPrompt: adapted.systemPrompt,
      prompt: adapted.prompt,
      signal: controller.signal,
    });

    const parsed = adapted.hasTools
      ? extractToolCalls(result.text)
      : { cleanText: result.text, toolCalls: [] as NormalizedToolCall[] };

    const contentBlocks: Array<Record<string, unknown>> = [];
    if (result.thoughtText.trim()) {
      contentBlocks.push({ type: "thinking", thinking: result.thoughtText });
    }
    if (parsed.cleanText) {
      contentBlocks.push({ type: "text", text: parsed.cleanText });
    }
    for (const tc of parsed.toolCalls) {
      contentBlocks.push({
        type: "tool_use",
        id: tc.id.replace(/^call_/, "toolu_"),
        name: tc.name,
        input: tc.argumentsObj,
      });
    }
    if (contentBlocks.length === 0) {
      contentBlocks.push({ type: "text", text: "" });
    }

    const stopReason =
      parsed.toolCalls.length > 0 ? "tool_use" : mapStopReasonToAnthropic(result.stopReason);

    sendJson(res, 200, {
      id: messageId,
      type: "message",
      role: "assistant",
      model: resolvedModel,
      content: contentBlocks,
      stop_reason: stopReason,
      stop_sequence: null,
      usage: {
        input_tokens: result.usage.inputTokens,
        output_tokens: result.usage.outputTokens,
        cache_read_input_tokens: result.usage.cachedReadTokens ?? 0,
        cache_creation_input_tokens: result.usage.cachedWriteTokens ?? 0,
      },
    });

    deps.keyStore.recordRequest(keyId, {
      endpoint: "/v1/messages",
      keyName,
      requestedModel,
      resolvedModel,
      stream: false,
      status: 200,
      durationMs: Date.now() - startedAt,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const aborted = controller.signal.aborted;
    const errStatus = aborted ? 499 : getUpstreamErrorStatus(err);
    if (!aborted && !res.writableEnded && !res.destroyed) {
      sendAnthropicError(res, errStatus, msg, errStatus === 403 ? "permission_error" : "api_error");
    }
    deps.keyStore.recordRequest(keyId, {
      endpoint: "/v1/messages",
      keyName,
      requestedModel,
      resolvedModel,
      stream: false,
      status: errStatus,
      durationMs: Date.now() - startedAt,
      inputTokens: 0,
      outputTokens: 0,
      error: msg,
    });
  } finally {
    cleanup();
  }
}

function buildResponsesPayload(
  responseId: string,
  msgId: string,
  created: number,
  model: string,
  text: string,
  usage: { inputTokens: number; outputTokens: number; totalTokens: number },
) {
  return {
    id: responseId,
    object: "response",
    created_at: created,
    status: "completed",
    model,
    output: [
      {
        id: msgId,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    output_text: text,
    usage: {
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      total_tokens: usage.totalTokens,
    },
  };
}

function formatOpenAiUsage(usage: {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens?: number;
  thoughtTokens?: number;
  totalTokens: number;
}) {
  return {
    prompt_tokens: usage.inputTokens,
    completion_tokens: usage.outputTokens,
    total_tokens: usage.totalTokens || usage.inputTokens + usage.outputTokens,
    prompt_tokens_details: {
      cached_tokens: usage.cachedReadTokens ?? 0,
    },
    completion_tokens_details: {
      reasoning_tokens: usage.thoughtTokens ?? 0,
    },
  };
}

function mapStopReasonToOpenAi(stopReason: string): string {
  if (stopReason === "max_tokens") return "length";
  return "stop";
}

function mapStopReasonToAnthropic(stopReason: string): string {
  if (stopReason === "max_tokens") return "max_tokens";
  return "end_turn";
}
