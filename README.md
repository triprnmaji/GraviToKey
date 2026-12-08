# GraviToKey

Lightweight TypeScript + Node web client & **9router-style API Key Gateway** for **Antigravity ACP (`agy acp --stdio`)** with browser-based Google OAuth login (`oauth-personal`).

## Features

- Spawns `agy acp --stdio` and completes the ACP `initialize` handshake.
- Detects authentication status and supports **Log in with Google (Browser OAuth)** via ACP `authenticate` (`methodId: "oauth-personal"`), as well as `oauth-business`, `gemini-api-key`, and `auth/logout`.
- **Local API Key Gateway (`gtk-...`)**: Generates and manages local API keys persisted in `.gravitokey/gateway.json`.
- **OpenAI & Anthropic Compatible Endpoints**:
  - `GET /v1/models`
  - `POST /v1/chat/completions` (streaming & non-streaming, reasoning, images, tool calling)
  - `POST /v1/responses` (streaming & non-streaming)
  - `POST /v1/messages` & `POST /v1/messages/count_tokens` (Claude Code / Anthropic SDK compatible)
- Streams live ACP JSON-RPC 2.0 wire traffic and API request logs over Server-Sent Events (SSE).

## Prerequisites

- **Node.js 22+**
- **`agy` CLI** available on `PATH` (or configure `AGY_BIN` / ACP Binary in the UI)

## Run

Double-click **`run.bat`** on Windows (auto-installs dependencies, builds, and launches the server), or run manually:

```bash
npm install
npm run dev
```

Then open `http://127.0.0.1:4310` (it opens automatically in a normal terminal).

## Use as an API Key

Copy your `gtk-...` key from the **API Key Gateway** panel in the UI:

- **OpenAI Base URL**: `http://127.0.0.1:4310/v1`
- **Anthropic / Claude Code Base URL**: `http://127.0.0.1:4310`

## Scripts

- `npm run dev` — Run with `tsx watch`
- `npm run typecheck` — Run TypeScript type checking
- `npm run build` — Compile TypeScript into `dist/`
- `npm run start:prod` — Run compiled `dist/server.js`
