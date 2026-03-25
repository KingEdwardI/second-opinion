# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Run Commands

```bash
pnpm install              # Install MCP server dependencies
pnpm build                # Compile TypeScript (tsc) → dist/
pnpm start                # Run compiled MCP server (stdio transport)

cd web && pnpm install    # Install dashboard dependencies (separate package)
pnpm dashboard            # Start dashboard at http://localhost:3456
pnpm dashboard:dev        # Start dashboard with --watch for auto-reload
```

There are no tests configured. TypeScript strict mode is enabled.

## Architecture

This is an MCP (Model Context Protocol) server that lets Claude Code consult other LLMs via the OpenRouter API. It has two main parts: the MCP server and a web dashboard.

### MCP Server (`src/`)

The server runs over stdio and exposes 6 tools, 4 prompt templates, and 1 resource to the host (Claude Code).

**Flow: `index.ts` → `agent.ts` → `openrouter.ts` + `agent-tools.ts`**

- **`index.ts`** — MCP server setup. Registers all tools (`list_models`, `consult_llm`, `consult_multiple`, `rate_response`, `get_model_rankings`, `suggest_models`), prompt templates, and the `openrouter://models` resource. Handles cost estimation and auto-records every consultation to performance tracking.
- **`agent.ts`** — Agent loop that drives consulted LLMs through multi-turn tool use. Manages token budgets, per-turn tool call deduplication via `turnCache`, and caps at 50 turns. Returns a `ConsultResult` with response, token usage, tool call log, and citations.
- **`agent-tools.ts`** — Six sandboxed tools given to consulted models: `read_file`, `list_directory`, `search_files`, `grep`, `run_command`, `semantic_search`. All file operations are confined to a sandbox root via `safePath()` with symlink resolution. Shell commands are parsed into arg arrays (no shell invocation) with a whitelist (`ALLOWED_COMMANDS`) and metacharacter blocking.
- **`openrouter.ts`** — OpenRouter API client. Model list is cached for 10 minutes. `chatCompletion()` retries on 5xx/429 with linear backoff (max 3 attempts). Skips retry on 4xx client errors.
- **`performance.ts`** — Records consultations to `~/.openrouter-mcp/model-performance.json`. Composite scoring (0-100) weights: explicit rating 50%, response rate 25%, tool engagement 15%, token efficiency 10% (reweighted when no rating exists). Exports dashboard query functions used by both MCP tools and the web server.

### Web Dashboard (`web/`)

A separate Express app (`web/server.js`) that imports the compiled `performance.ts` via `createRequire()` from `../dist/performance.js`. Serves a vanilla JS + Chart.js frontend from `web/public/index.html`. The MCP server must be built (`pnpm build`) before the dashboard can start.

## Key Design Decisions

- **Sandbox isolation**: Consulted LLMs cannot escape the working directory. `safePath()` resolves symlinks and blocks path traversal. The `run_command` tool uses `execFileSync` (no shell) with argument-level metacharacter blocking.
- **Two package.json files**: Root for the MCP server (TypeScript), `web/` for the dashboard (plain JS + Express). They share no dependencies.
- **Performance data is global**: Stored at `~/.openrouter-mcp/model-performance.json`, not per-project. Records auto-prune after 1 year.
- **Category inference**: `inferCategory()` in `performance.ts` uses regex keyword counting to classify prompts into task categories. No LLM call involved.
- **Citation tracking**: Uses a mutable `activeCitations` array set per agent run via `createCitationContext()`. Not thread-safe if multiple agent loops run concurrently in the same process (but `consult_multiple` runs them via `Promise.allSettled` which shares the same context risk).

## Environment

- Requires `OPENROUTER_API_KEY` env var (set when adding via `claude mcp add`)
- Uses `fd` (falls back to `find`) and `rg` (ripgrep) for file/content search in agent tools
- ESM throughout (`"type": "module"` in both package.json files)
- TypeScript 6, targeting ES2022 with Node16 module resolution
