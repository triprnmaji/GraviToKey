<div align="center">

<img src="public/favicon.svg" alt="GraviToKey" width="84" height="84" />

# GraviToKey

<code>run.bat</code> · <code>http://127.0.0.1:4310/v1</code>

[Quick Start](#quick-start) · [API Endpoints](#api-endpoints) · [Integrations](#integrations) · [Features](#features) · [Configuration](#configuration) · [FAQ](#faq)

[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Dependencies](https://img.shields.io/badge/runtime_deps-0-4d7cfe?style=flat-square)](package.json)
[![API](https://img.shields.io/badge/API-OpenAI_%2B_Anthropic-2ec492?style=flat-square)](#api-endpoints)
[![GitHub](https://img.shields.io/badge/GitHub-triprnmaji%2FGraviToKey-1c192b?style=flat-square&logo=github)](https://github.com/triprnmaji/GraviToKey)

<br />

[![Star History Chart](https://api.star-history.com/svg?repos=triprnmaji/GraviToKey&type=Date)](https://star-history.com/#triprnmaji/GraviToKey&Date)

</div>

---

**GraviToKey** turns your local **Antigravity CLI (`agy acp --stdio`)** and Google OAuth session into a **9router-style OpenAI & Anthropic-compatible API Key Gateway**. Built with Node.js 22+ and TypeScript with **zero external runtime dependencies**, it handles browser OAuth, one-click `agy` installation, local `gtk-...` API key management, streaming SSE responses, tool calling, and live JSON-RPC 2.0 wire inspection from a single local dashboard.

## Overview

Instead of writing custom stdio JSON-RPC 2.0 code for ACP, GraviToKey bridges Antigravity into standard HTTP endpoints so any editor, CLI agent, or SDK works out of the box.

| **Before: raw `agy acp --stdio`** | **After: GraviToKey Gateway** |
|:--|:--|
| Stdio-only JSON-RPC 2.0 (`initialize`, `session/new`, `session/prompt`, `session/update`) tied to a single local process. | Standard HTTP API at `http://127.0.0.1:4310/v1` and `http://127.0.0.1:4310` protected by local `gtk-...` API keys. |
| Only usable by ACP-aware hosts; cannot be plugged into OpenAI/Anthropic tools or SDKs. | Works directly with **Claude Code**, **Cursor**, **Cline**, **Roo Code**, **OpenCode**, **OpenAI SDK**, **Anthropic SDK**, and custom clients. |

<details>
<summary>Click here for supported models, auth methods, and dashboard capabilities</summary>

### Authentication methods supported
- **Continue with Google (`oauth-personal`)** — Browser OAuth with automatic URL capture & fallback copy link (`BROWSER` shim on POSIX, native launcher on Windows).
- **Enterprise GCP (`oauth-business`)** — Gemini Enterprise authentication.
- **Gemini API Key (`gemini-api-key`)** — Direct API key authentication inside ACP.
- **One-Click `agy` Installer** — Automatically detects missing `agy` binary and installs the official CLI directly from the UI.

### Models exposed via `/v1/models`
When authenticated, GraviToKey dynamically exposes all models returned by `agy acp` (plus base aliases):
- **Gemini 4**: `gemini-4-neon-*`, `gemini-4-carbon-*`, `gemini-4-hydrogen-*` (`low`, `medium`, `high`, `xhigh`)
- **Orchestrator**: `gemini-pro-orchestrator-neon`, `gemini-pro-orchestrator`, `gemini-pro-orchestrator-argon`
- **Claude 5.5**: `claude-sonnet-5-5-*`, `claude-opus-5-5-*` (`low`, `medium`, `high`)
- **Smart Aliases**: `default`, `auto`, plus common external names (`gpt-4o`, `claude-3-5-sonnet`, `gemini-2.5-pro`, etc.) when **Auto-fallback unknown models** is enabled.

### Live Dashboard
- **API Key Management**: Create, show/hide, copy, pause/enable, rotate, and delete `gtk-...` keys.
- **Quick Connect Snippets**: Pre-filled copyable configs for `cURL`, `OpenAI SDK`, `Claude Code`, and `Cursor / Cline`.
- **ACP Wire Inspector**: Real-time SSE stream of outbound/inbound JSON-RPC messages, `stderr`, and installer logs.
- **Recent API Requests**: Live feed with HTTP status, resolved model, latency (`ms`), and token counts.

</details>

## Quick Start

### Prerequisites

- **Node.js 22+**
- **`agy` CLI** — Optional before launch; if `agy` is not detected, GraviToKey shows a one-click **Install Antigravity (`agy`)** button right in the UI.

### Windows One-Click (Recommended)

Double-click **[run.bat](run.bat)** (or run it from terminal). It checks Node.js, runs `npm install` on first run, compiles TypeScript, replaces any stale listener on port `4310`, starts the server, and opens the dashboard in your browser.

```bat
run.bat
```

### Manual / Cross-Platform

```bash
git clone -b production https://github.com/triprnmaji/GraviToKey.git
cd GraviToKey
npm install
npm run dev
```

For a production build:

```bash
npm run build
npm run start:prod
```

Then open **`http://127.0.0.1:4310`**:

1. If `agy` is not installed yet, click **Install Antigravity (`agy`)** in the setup banner.
2. Click **Continue with Google** and finish OAuth in your browser.
3. Copy your auto-generated **`gtk-...`** key from the **API Key Gateway** panel.

## API Endpoints

Every `/v1/*` route supports CORS (`OPTIONS`) and accepts keys via `Authorization: Bearer gtk-...`, `x-api-key: gtk-...`, or `x-goog-api-key: gtk-...`.

To prevent 404 errors across clients with different base URL conventions, GraviToKey automatically accepts **both** `/v1/...` and root paths (as well as accidental `/v1/v1/...`).

| Endpoint | Root Alias | Method | Description |
|----------|------------|--------|-------------|
| `/v1/models` | `/models` | `GET` | List available ACP models & aliases |
| `/v1/models/:id` | `/models/:id` | `GET` | Retrieve a single model object |
| `/v1/chat/completions` | `/chat/completions` | `POST` | OpenAI Chat Completions (stream & non-stream, reasoning, images, tools) |
| `/v1/responses` | `/responses` | `POST` | OpenAI Responses API (stream & non-stream) |
| `/v1/messages` | `/messages` | `POST` | Anthropic Messages API (Claude Code & SDK compatible) |
| `/v1/messages/count_tokens` | `/messages/count_tokens` | `POST` | Token count estimator for Claude Code |
| `/health` | — | `GET` | Server & ACP authentication status |

## Integrations

Pick the tool or SDK you use and replace `gtk-...` with the key shown in your dashboard.

### Claude Code

```bash
export ANTHROPIC_BASE_URL="http://127.0.0.1:4310"
export ANTHROPIC_AUTH_TOKEN="gtk-your-api-key"
export ANTHROPIC_MODEL="claude-sonnet-5-5-high"
claude
```

On Windows PowerShell:

```powershell
$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:4310"
$env:ANTHROPIC_AUTH_TOKEN = "gtk-your-api-key"
$env:ANTHROPIC_MODEL = "claude-sonnet-5-5-high"
claude
```

### Cursor / Cline / Roo Code / OpenCode

Select **OpenAI Compatible** provider and enter:

```text
Base URL : http://127.0.0.1:4310/v1
API Key  : gtk-your-api-key
Model ID : gemini-4-neon-high
```

*(Clients that append `/models` directly to `http://127.0.0.1:4310` without `/v1` also work automatically.)*

### OpenAI SDK (JavaScript / TypeScript)

```ts
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://127.0.0.1:4310/v1",
  apiKey: "gtk-your-api-key",
});

const res = await client.chat.completions.create({
  model: "gemini-4-neon-high",
  messages: [{ role: "user", content: "Hello from GraviToKey!" }],
});

console.log(res.choices[0].message.content);
```

### OpenAI SDK (Python)

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:4310/v1",
    api_key="gtk-your-api-key",
)

resp = client.chat.completions.create(
    model="claude-sonnet-5-5-high",
    messages=[{"role": "user", "content": "Hello from Python!"}],
    stream=True,
)
for chunk in resp:
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)
```

### Anthropic SDK (TypeScript)

```ts
import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({
  baseURL: "http://127.0.0.1:4310",
  apiKey: "gtk-your-api-key",
});

const msg = await client.messages.create({
  model: "claude-sonnet-5-5-high",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Hello!" }],
});
```

### cURL

```bash
curl http://127.0.0.1:4310/v1/chat/completions \
  -H "Authorization: Bearer gtk-your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini-4-neon-high",
    "messages": [{"role": "user", "content": "Hello!"}]
  }'
```

## Features

| Module | File | Responsibility |
|--------|------|----------------|
| HTTP Server & SSE | [src/server.ts](src/server.ts) | Serves static dashboard, SSE live events, key APIs, and `/v1` routing with 25 MB JSON limit |
| ACP Process Client | [src/acp/client.ts](src/acp/client.ts) | Spawns `agy acp --stdio`, manages OAuth, auto-installs `agy`, runs parallel isolated API sessions |
| Browser Shim | [src/acp/browserShim.ts](src/acp/browserShim.ts) | Captures OAuth URLs on POSIX and safely launches the default browser on Windows |
| API Key Store | [src/api/keyStore.ts](src/api/keyStore.ts) | Persists `gtk-...` keys atomically in `.gravitokey/gateway.json` with timing-safe verification |
| Model Resolver | [src/api/modelResolver.ts](src/api/modelResolver.ts) | Maps exact ACP models, `reasoning_effort` suffixes, and external aliases |
| Prompt & Tool Adapter | [src/api/promptAdapter.ts](src/api/promptAdapter.ts) | Converts messages, base64 images, `response_format`, and OpenAI/Anthropic tools with streaming tag filtering |
| API Router | [src/api/v1Router.ts](src/api/v1Router.ts) | Implements OpenAI & Anthropic endpoints, CORS, SSE streaming, and abort-to-`session/cancel` |

### Robustness Highlights

- **Isolated Stateless Sessions**: API calls run in an isolated temp sandbox directory (`gravitokey-api-sandbox`), never mutating your workspace or clobbering the UI session.
- **Concurrent Streaming**: Multiple API requests run in parallel on one `agy` process, routed cleanly by `sessionId`.
- **Mid-Stream Cancellation**: Closing the HTTP connection triggers ACP `session/cancel` and `session/close` automatically (`499`).
- **Upstream Verification Guard**: If upstream Antigravity responds with `Verification Required` and no token usage, GraviToKey returns HTTP `403 permission_error` rather than forwarding it as a valid `200` reply.
- **Atomic Persistence**: Keys and stats are written via `.tmp` + rename so crashes cannot corrupt `.gravitokey/gateway.json`.

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `4310` | HTTP server port |
| `HOST` | `127.0.0.1` | Bind host (`127.0.0.1` keeps access local) |
| `AGY_BIN` | `agy` | Path or command name for the Antigravity CLI |
| `AGY_GEMINI_DIR` | — | Optional `--gemini-dir` profile isolation flag |
| `AGY_APP_DATA_DIR` | — | Optional `--app-data-dir` profile isolation flag |
| `GRAVITOKEY_API_KEY` | — | Optional static API key accepted alongside stored keys |
| `NO_OPEN` | — | Set `1` to skip auto-opening the browser on boot |

### Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Run in watch mode via `tsx watch` |
| `npm start` | Run directly via `tsx` |
| `npm run typecheck` | Run `tsc --noEmit` |
| `npm run build` | Compile TypeScript into `dist/` |
| `npm run start:prod` | Run compiled `dist/server.js` |

## FAQ

**Where are my API keys stored?**
Locally in `.gravitokey/gateway.json` (gitignored, file mode `0600`). Delete or rotate any key anytime from the dashboard.

**Why do I get `401` on `/models` or `/chat/completions`?**
Either the `Authorization: Bearer gtk-...` header is missing/paused/invalid, or you haven't finished **Continue with Google** login in the GraviToKey UI (`http://127.0.0.1:4310`) yet.

**Why do I get `403 Upstream Antigravity account requires verification`?**
Your Google/Antigravity account itself is requesting verification from Google upstream. Complete the verification for that account or re-authenticate with a verified Google account.

**Does function/tool calling work with Cursor, Cline, or Claude Code?**
Yes. OpenAI `tools` and Anthropic `tools` are bridged into structured tool instructions with a streaming `<gravitokey_tool_calls>` filter, returning standard `tool_calls` (`finish_reason: "tool_calls"`) or Anthropic `tool_use` blocks.

**Why does `run.bat` stop an existing `node` process on port `4310`?**
So double-clicking `run.bat` after an update always replaces any stale server process cleanly instead of failing with `EADDRINUSE`.

<hr>

<p align="center"><em>“Keep your OAuth session local.<br>
Turn Antigravity ACP into a standard API key in one click.”</em></p>

<hr>

## Contributing

Found a bug or want to add support for another API format or client? Open an [issue](https://github.com/triprnmaji/GraviToKey/issues) or submit a pull request on [triprnmaji/GraviToKey](https://github.com/triprnmaji/GraviToKey).
