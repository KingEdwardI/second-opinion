# openrouter-mcp

An MCP server that gives Claude Code the ability to consult other LLMs for second opinions, code reviews, security audits, and more. Routes through [OpenRouter](https://openrouter.ai) for access to hundreds of models.

Built-in performance tracking learns which models are best at which tasks, and a web dashboard visualizes the results.

## Features

- **Consult any LLM** — Query GPT-5, Gemini, Grok, DeepSeek, Mistral, Qwen, and hundreds more via OpenRouter
- **Agentic tool use** — Consulted models get their own sandboxed tools (file reading, grep, directory listing, shell commands) to explore your codebase independently
- **Multi-model consensus** — Query 2-5 models simultaneously and compare responses side-by-side
- **Performance tracking** — Every consultation is automatically scored on response rate, tool usage, token efficiency, and cost. Explicit 1-5 ratings refine the rankings over time.
- **Model recommendations** — `suggest_models` picks the best model for your task type based on historical data
- **Web dashboard** — Real-time charts for cost over time, category breakdown, model leaderboard, and expandable consultation history with full prompts/responses
- **Security sandboxing** — Path traversal protection, symlink resolution, command whitelisting, shell metacharacter blocking, no interpreter access
- **Prompt templates** — Predefined MCP prompts for code review, security audit, architecture review, and bug analysis
- **Cost tracking** — Per-consultation cost breakdown with pre-consultation estimates
- **Tool call deduplication** — Detects and caches duplicate tool calls within a turn
- **Retry with backoff** — Automatic retries on 5xx/429 errors

## Setup

```bash
# Clone and install
git clone <repo-url>
cd openrouter-mcp
pnpm install
pnpm build

# Install dashboard dependencies
cd web && pnpm install && cd ..
```

Get an API key from [openrouter.ai/keys](https://openrouter.ai/keys), then follow the instructions for your tool below.

### Claude Code

```bash
claude mcp add openrouter -s user \
  -e "OPENROUTER_API_KEY=your-key-here" \
  -- node /path/to/openrouter-mcp/dist/index.js
```

### OpenAI Codex CLI

Add to `~/.codex/config.toml` (global) or `.codex/config.toml` (project):

```toml
[mcp_servers.openrouter]
command = "node"
args = ["/path/to/openrouter-mcp/dist/index.js"]

[mcp_servers.openrouter.env]
OPENROUTER_API_KEY = "your-key-here"
```

### OpenCode

Add to `opencode.json` at your project root:

```json
{
  "mcp": {
    "openrouter": {
      "type": "local",
      "command": ["node", "/path/to/openrouter-mcp/dist/index.js"],
      "enabled": true,
      "environment": {
        "OPENROUTER_API_KEY": "your-key-here"
      }
    }
  }
}
```

### Cursor

Add to `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "openrouter": {
      "command": "node",
      "args": ["/path/to/openrouter-mcp/dist/index.js"],
      "env": {
        "OPENROUTER_API_KEY": "your-key-here"
      }
    }
  }
}
```

### Windsurf

Add to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "openrouter": {
      "command": "node",
      "args": ["/path/to/openrouter-mcp/dist/index.js"],
      "env": {
        "OPENROUTER_API_KEY": "your-key-here"
      }
    }
  }
}
```

### Cline (VS Code)

Add via Cline's MCP Servers UI, or edit `cline_mcp_settings.json`:

```json
{
  "mcpServers": {
    "openrouter": {
      "command": "node",
      "args": ["/path/to/openrouter-mcp/dist/index.js"],
      "env": {
        "OPENROUTER_API_KEY": "your-key-here"
      },
      "alwaysAllow": [],
      "disabled": false
    }
  }
}
```

### Any MCP-compatible tool

This is a standard stdio MCP server. Any tool that supports the [Model Context Protocol](https://modelcontextprotocol.io) can use it. Set the command to `node /path/to/openrouter-mcp/dist/index.js` and pass `OPENROUTER_API_KEY` as an environment variable.

## MCP Tools

| Tool | Description |
|------|-------------|
| `list_models` | Browse available models with pricing, context length, and capability filters |
| `consult_llm` | Send a prompt to any model with optional token budget, custom system prompt, and working directory |
| `consult_multiple` | Query 2-5 models in parallel and compare responses |
| `rate_response` | Rate a model's response 1-5 to improve future recommendations |
| `get_model_rankings` | View model leaderboard by task category |
| `suggest_models` | Get top model recommendations for a task type based on historical performance |

## MCP Prompts

- `code-review` — Structured code review with configurable focus areas
- `security-audit` — OWASP-style security analysis with severity ratings
- `architecture-review` — Design and scalability analysis
- `bug-analysis` — Root cause debugging workflow

## MCP Resources

- `openrouter://models` — Browsable model catalog with pricing

## Dashboard

```bash
pnpm dashboard
# Opens at http://localhost:3456
```

The dashboard shows:
- Summary cards (total consultations, spend, top model, avg rating)
- Cost and consultation volume over time
- Category breakdown (code-review, security, architecture, debugging, etc.)
- Model leaderboard with composite scores
- Expandable consultation history with full prompts, responses, tool call logs, and file citations

## Agent Tools

When a model is consulted, it gets access to these sandboxed tools to explore the target codebase:

| Tool | Description |
|------|-------------|
| `read_file` | Read files with optional line ranges |
| `list_directory` | Explore project structure (recursive, max 3 levels) |
| `search_files` | Glob-based file search via `fd`/`find` |
| `grep` | Ripgrep-powered content search with context lines |
| `semantic_search` | Multi-strategy search combining filename, content, and structural matching |
| `run_command` | Whitelisted read-only commands (`git log`, `wc`, `jq`, etc.) |

All file operations are sandboxed to the working directory with symlink resolution. Shell commands are parsed into argument arrays (no shell invocation) with metacharacter blocking.

## Performance Tracking

Every consultation automatically records:
- Whether the model responded (non-empty output)
- Tool call count and files examined
- Token usage (prompt, completion, total)
- Duration and cost
- Full prompt and response text

The composite score (0-100) blends:
- Explicit rating: 50% (when rated)
- Response rate: 25%
- Tool engagement: 15%
- Token efficiency: 10%

Data is stored at `~/.openrouter-mcp/model-performance.json`.

## Project Structure

```
src/
  index.ts          # MCP server, tool/resource/prompt definitions
  agent.ts          # Agent loop with token budget and deduplication
  agent-tools.ts    # Sandboxed tool implementations
  openrouter.ts     # OpenRouter API client with retry logic
  performance.ts    # Performance tracking, scoring, and dashboard queries
web/
  server.js         # Express dashboard API
  public/index.html # Dashboard UI (Chart.js, vanilla JS)
```

## License

ISC
