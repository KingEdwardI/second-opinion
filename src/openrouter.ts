const BASE_URL = "https://openrouter.ai/api/v1";

export interface OpenRouterModel {
  id: string;
  name: string;
  description: string;
  context_length: number;
  pricing: {
    prompt: string;
    completion: string;
  };
  architecture: {
    modality: string;
    input_modalities: string[];
    output_modalities: string[];
  };
  supported_parameters: string[];
  top_provider: {
    max_completion_tokens: number | null;
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

function getApiKey(): string {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY environment variable is required");
  return key;
}

function headers(): Record<string, string> {
  return {
    Authorization: `Bearer ${getApiKey()}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "https://github.com/openrouter-mcp",
    "X-Title": "OpenRouter MCP Server",
  };
}

// --- Model cache (refreshed every 10 minutes) ---
let modelCache: OpenRouterModel[] | null = null;
let modelCacheTime = 0;
const MODEL_CACHE_TTL = 10 * 60 * 1000;

export async function listModels(): Promise<OpenRouterModel[]> {
  if (modelCache && Date.now() - modelCacheTime < MODEL_CACHE_TTL) {
    return modelCache;
  }

  const res = await fetch(`${BASE_URL}/models`, { headers: headers() });
  if (!res.ok) throw new Error(`OpenRouter API error: ${res.status} ${await res.text()}`);
  let data: { data: OpenRouterModel[] };
  try {
    data = (await res.json()) as { data: OpenRouterModel[] };
  } catch (e) {
    throw new Error(`OpenRouter API: Failed to parse JSON response: ${(e as Error).message}`);
  }

  modelCache = data.data;
  modelCacheTime = Date.now();
  return data.data;
}

export async function getModelPricing(modelId: string): Promise<{ promptPer1M: number; completionPer1M: number } | null> {
  const models = await listModels();
  const model = models.find((m) => m.id === modelId);
  if (!model) return null;
  // OpenRouter returns per-token pricing (e.g. "0.0000003"), multiply to get per-1M
  return {
    promptPer1M: parseFloat(model.pricing?.prompt ?? "0") * 1_000_000,
    completionPer1M: parseFloat(model.pricing?.completion ?? "0") * 1_000_000,
  };
}

const MAX_RETRIES = 3;
const RETRY_BACKOFF_MS = 1000;

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function chatCompletion(
  model: string,
  messages: ChatMessage[],
  tools?: ToolDefinition[],
): Promise<{
  message: ChatMessage;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}> {
  const body: Record<string, unknown> = { model, messages };
  if (tools && tools.length > 0) {
    body.tools = tools;
  }

  let lastError: Error | null = null;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(`${BASE_URL}/chat/completions`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(body),
      });

      // Don't retry client errors (4xx), only server errors (5xx) and rate limits (429)
      if (!res.ok) {
        const text = await res.text();
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          throw new Error(`OpenRouter API error: ${res.status} ${text}`);
        }
        lastError = new Error(`OpenRouter API error: ${res.status} ${text}`);
        if (attempt < MAX_RETRIES - 1) {
          await sleep(RETRY_BACKOFF_MS * (attempt + 1));
          continue;
        }
        throw lastError;
      }

      let data: {
        choices: Array<{ message: ChatMessage }>;
        usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
      };
      try {
        data = (await res.json()) as typeof data;
      } catch (e) {
        throw new Error(`OpenRouter API: Failed to parse JSON response: ${(e as Error).message}`);
      }

      return {
        message: data.choices[0].message,
        usage: data.usage,
      };
    } catch (e) {
      lastError = e as Error;
      // Retry on network errors, not on parse/client errors
      if ((e as Error).message?.includes("Failed to parse") || (e as Error).message?.includes("API error: 4")) {
        throw e;
      }
      if (attempt < MAX_RETRIES - 1) {
        await sleep(RETRY_BACKOFF_MS * (attempt + 1));
        continue;
      }
    }
  }

  throw lastError ?? new Error("OpenRouter API: max retries exceeded");
}
