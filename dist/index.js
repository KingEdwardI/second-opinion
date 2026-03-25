#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { listModels, getModelPricing } from "./openrouter.js";
import { runAgentLoop } from "./agent.js";
import { detectProjectType } from "./agent-tools.js";
import { recordConsultation, rateLatestByModel, getModelStats, suggestModelsForTask, inferCategory, getRecordCount, TASK_CATEGORIES, } from "./performance.js";
const server = new McpServer({
    name: "openrouter-mcp",
    version: "2.0.0",
});
// --- Helpers ---
function formatCost(tokens, pricePer1M) {
    return `$${((tokens / 1_000_000) * pricePer1M).toFixed(4)}`;
}
async function buildMetadata(result) {
    const pricing = await getModelPricing(result.model);
    const meta = {
        model: result.model,
        turns: result.turns,
        duration_ms: result.durationMs,
        tokens: {
            prompt: result.promptTokens,
            completion: result.completionTokens,
            total: result.totalTokens,
        },
        tool_calls_count: result.toolCalls.length,
    };
    if (pricing) {
        const totalCost = (result.promptTokens / 1_000_000) * pricing.promptPer1M +
            (result.completionTokens / 1_000_000) * pricing.completionPer1M;
        meta.cost = {
            prompt: formatCost(result.promptTokens, pricing.promptPer1M),
            completion: formatCost(result.completionTokens, pricing.completionPer1M),
            total: `$${totalCost.toFixed(4)}`,
        };
    }
    if (result.stoppedByBudget) {
        meta.stopped_by_budget = true;
    }
    if (result.citations.length > 0) {
        const uniqueFiles = [...new Set(result.citations.map((c) => c.path))];
        meta.files_examined = uniqueFiles;
    }
    if (result.toolCalls.length > 0) {
        meta.tools_used = result.toolCalls;
    }
    return meta;
}
async function autoRecord(result, category, prompt, workingDirectory) {
    const uniqueFiles = [...new Set(result.citations.map((c) => c.path))];
    // Calculate actual cost
    let costUsd = null;
    const pricing = await getModelPricing(result.model);
    if (pricing) {
        costUsd =
            (result.promptTokens / 1_000_000) * pricing.promptPer1M +
                (result.completionTokens / 1_000_000) * pricing.completionPer1M;
        costUsd = Math.round(costUsd * 10000) / 10000;
    }
    // Extract unique tool names from the call log (use regex to handle parens in args)
    const toolNames = [...new Set(result.toolCalls.map((c) => c.match(/^([^(\s]+)\(/)?.[1] ?? "unknown"))];
    return recordConsultation(result.model, category, {
        responded: result.response !== "(no response)" && result.response.length > 10,
        toolCallCount: result.toolCalls.length,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        totalTokens: result.totalTokens,
        durationMs: result.durationMs,
        stoppedByBudget: result.stoppedByBudget,
        filesExamined: uniqueFiles.length,
    }, {
        promptSummary: prompt.slice(0, 200),
        responsePreview: result.response.slice(0, 500),
        fullPrompt: prompt,
        fullResponse: result.response,
        costUsd,
        toolsUsed: toolNames,
        toolCallLog: result.toolCalls,
        filesRead: uniqueFiles.slice(0, 20),
        workingDirectory,
    });
}
function formatResponse(result, meta) {
    const parts = [`=== Consultation Response (${result.model}) ===\n\n${result.response}`];
    parts.push(`\n--- Metadata ---\n${JSON.stringify(meta, null, 2)}`);
    return parts.join("\n");
}
const DEFAULT_SYSTEM_PROMPT = `You are an expert software engineer consulted for a second opinion. You have tools available to explore the codebase and gather context independently.

Your approach:
1. Read the request carefully
2. Use your tools to examine relevant files, search for patterns, and understand the codebase structure
3. Provide a thorough, well-reasoned response based on what you find
4. Be direct and specific — cite file paths and line numbers when relevant
5. If you disagree with an approach, explain why with concrete alternatives

You are being consulted by another AI assistant (Claude) that is helping a developer. Your response will be relayed back to that assistant. Be concise but thorough.`;
// --- Tool: list_models ---
server.tool("list_models", "List available LLM models from OpenRouter with pricing and capability details. Use this to discover which models are available before consulting one. You can filter by keyword to narrow results.", {
    filter: z
        .string()
        .optional()
        .describe("Optional keyword filter to narrow models (e.g. 'gpt', 'claude', 'gemini', 'llama', 'reasoning'). Searches name, id, and description."),
    sort_by: z
        .enum(["name", "context_length", "price_prompt", "price_completion"])
        .optional()
        .describe("Sort results by field. Default: name"),
    limit: z
        .number()
        .optional()
        .describe("Max number of models to return. Default: 30"),
}, async ({ filter, sort_by, limit }) => {
    try {
        let models = await listModels();
        if (filter) {
            const f = filter.toLowerCase();
            models = models.filter((m) => m.id.toLowerCase().includes(f) ||
                m.name.toLowerCase().includes(f) ||
                (m.description && m.description.toLowerCase().includes(f)));
        }
        const sortKey = sort_by ?? "name";
        models.sort((a, b) => {
            switch (sortKey) {
                case "context_length":
                    return (b.context_length ?? 0) - (a.context_length ?? 0);
                case "price_prompt":
                    return parseFloat(a.pricing?.prompt ?? "0") - parseFloat(b.pricing?.prompt ?? "0");
                case "price_completion":
                    return parseFloat(a.pricing?.completion ?? "0") - parseFloat(b.pricing?.completion ?? "0");
                default:
                    return a.name.localeCompare(b.name);
            }
        });
        const maxResults = limit ?? 30;
        const slice = models.slice(0, maxResults);
        const formatted = slice.map((m) => ({
            id: m.id,
            name: m.name,
            description: m.description ?? "",
            context_length: m.context_length,
            pricing: {
                prompt_per_1m: `$${(parseFloat(m.pricing?.prompt ?? "0") * 1_000_000).toFixed(2)}`,
                completion_per_1m: `$${(parseFloat(m.pricing?.completion ?? "0") * 1_000_000).toFixed(2)}`,
            },
            modality: m.architecture?.modality ?? "unknown",
            max_completion_tokens: m.top_provider?.max_completion_tokens ?? null,
            supports_tools: m.supported_parameters?.includes("tools") ?? false,
        }));
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({ total_available: models.length, showing: slice.length, models: formatted }, null, 2),
                },
            ],
        };
    }
    catch (e) {
        return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
});
// --- Tool: consult_llm ---
server.tool("consult_llm", `Consult another LLM for a second opinion, alternative approach, or specialized analysis. The consulted LLM has its own tools for reading files, searching code, and running read-only commands, so it can independently gather context from the codebase.

Use this when you want:
- A different perspective on architecture, design, or implementation
- Code review from a different model
- Analysis of a bug or issue from another angle
- Help reasoning through a complex problem
- Specialized knowledge that another model might excel at`, {
    model: z
        .string()
        .describe("The OpenRouter model ID to consult (e.g. 'openai/gpt-4o', 'google/gemini-2.5-pro'). Use list_models to find available models."),
    prompt: z
        .string()
        .describe("What you want the other LLM to analyze, review, or help with. Be specific about what kind of input you want."),
    context: z
        .string()
        .optional()
        .describe("Optional additional context to provide (e.g. relevant code snippets, error messages, design constraints). The LLM can also gather its own context using its tools."),
    working_directory: z
        .string()
        .optional()
        .describe("Working directory for the consulted LLM's file operations. Defaults to current working directory."),
    system_prompt: z
        .string()
        .optional()
        .describe("Optional custom system prompt. If omitted, uses a default that encourages thorough analysis with tool use."),
    max_tokens_budget: z
        .number()
        .optional()
        .describe("Optional token budget cap. The consultation will stop early if this limit is reached. Useful for controlling costs."),
}, async ({ model, prompt, context, working_directory, system_prompt, max_tokens_budget }) => {
    const cwd = working_directory ?? process.cwd();
    const projectType = detectProjectType(cwd);
    let systemMsg = system_prompt ?? DEFAULT_SYSTEM_PROMPT;
    if (projectType !== "unknown" && !system_prompt) {
        systemMsg += `\n\nThis appears to be a ${projectType} project. Keep this in mind when reviewing code and suggesting solutions.`;
    }
    const fullPrompt = context ? `${prompt}\n\n--- Additional Context ---\n${context}` : prompt;
    // Pre-consultation cost estimate
    let costEstimate;
    const pricing = await getModelPricing(model);
    if (pricing) {
        const estPromptTokens = Math.ceil(fullPrompt.length / 4);
        const estCost = (estPromptTokens / 1_000_000) * pricing.promptPer1M;
        costEstimate = `$${estCost.toFixed(4)} (prompt only, actual will be higher with tool use)`;
    }
    try {
        const result = await runAgentLoop(model, systemMsg, fullPrompt, cwd, {
            maxTokenBudget: max_tokens_budget,
        });
        // Auto-track performance
        const category = inferCategory(fullPrompt);
        const recordId = await autoRecord(result, category, fullPrompt, cwd);
        const meta = await buildMetadata(result);
        if (costEstimate) {
            meta.initial_cost_estimate = costEstimate;
        }
        meta.performance_record_id = recordId;
        meta.inferred_category = category;
        return {
            content: [{ type: "text", text: formatResponse(result, meta) }],
        };
    }
    catch (e) {
        return { content: [{ type: "text", text: `Error consulting ${model}: ${e.message}` }], isError: true };
    }
});
// --- Tool: consult_multiple ---
server.tool("consult_multiple", `Consult multiple LLMs simultaneously and compare their responses. Useful for getting diverse perspectives, validating critical decisions, or building consensus on complex problems.

Each model runs independently with its own tool access. Results are returned side-by-side for comparison.`, {
    models: z
        .array(z.string())
        .min(2)
        .max(5)
        .describe("Array of OpenRouter model IDs to consult (2-5 models)"),
    prompt: z
        .string()
        .describe("The prompt to send to all models"),
    context: z
        .string()
        .optional()
        .describe("Optional shared context for all models"),
    working_directory: z
        .string()
        .optional()
        .describe("Working directory for file operations. Defaults to current working directory."),
    max_tokens_budget_per_model: z
        .number()
        .optional()
        .describe("Optional per-model token budget cap"),
}, async ({ models, prompt, context, working_directory, max_tokens_budget_per_model }) => {
    const cwd = working_directory ?? process.cwd();
    const projectType = detectProjectType(cwd);
    let systemMsg = DEFAULT_SYSTEM_PROMPT;
    if (projectType !== "unknown") {
        systemMsg += `\n\nThis appears to be a ${projectType} project. Keep this in mind when reviewing code and suggesting solutions.`;
    }
    const fullPrompt = context ? `${prompt}\n\n--- Additional Context ---\n${context}` : prompt;
    const results = await Promise.allSettled(models.map(async (model) => {
        return runAgentLoop(model, systemMsg, fullPrompt, cwd, {
            maxTokenBudget: max_tokens_budget_per_model,
        });
    }));
    const parts = [];
    let totalCostAll = 0;
    for (let i = 0; i < models.length; i++) {
        const settled = results[i];
        parts.push(`\n${"=".repeat(60)}`);
        parts.push(`MODEL ${i + 1}: ${models[i]}`);
        parts.push("=".repeat(60));
        if (settled.status === "fulfilled") {
            const result = settled.value;
            const category = inferCategory(fullPrompt);
            const recordId = await autoRecord(result, category, fullPrompt, cwd);
            const meta = await buildMetadata(result);
            meta.performance_record_id = recordId;
            meta.inferred_category = category;
            parts.push(`\n${result.response}`);
            parts.push(`\n--- Metadata ---\n${JSON.stringify(meta, null, 2)}`);
            // Accumulate cost
            const pricing = await getModelPricing(result.model);
            if (pricing) {
                totalCostAll +=
                    (result.promptTokens / 1_000_000) * pricing.promptPer1M +
                        (result.completionTokens / 1_000_000) * pricing.completionPer1M;
            }
        }
        else {
            parts.push(`\nError: ${settled.reason}`);
        }
    }
    parts.push(`\n${"=".repeat(60)}`);
    parts.push(`SUMMARY: ${models.length} models consulted, total estimated cost: $${totalCostAll.toFixed(4)}`);
    parts.push("=".repeat(60));
    return {
        content: [{ type: "text", text: parts.join("\n") }],
    };
});
// --- Tool: rate_response ---
server.tool("rate_response", `Rate the quality of a model's consultation response. This feeds into the performance tracking system so that over time, the best models for each task type can be identified and recommended.

Call this after reviewing a consultation response. The rating is stored persistently and used by suggest_models to recommend the best performers.`, {
    model: z
        .string()
        .describe("The model ID that produced the response (e.g. 'openai/gpt-4o')"),
    rating: z
        .number()
        .min(1)
        .max(5)
        .describe("Quality rating from 1-5. 1=useless, 2=poor, 3=adequate, 4=good, 5=excellent"),
    category: z
        .enum(TASK_CATEGORIES)
        .optional()
        .describe("Task category. If omitted, rates the most recent unrated consultation for this model."),
    notes: z
        .string()
        .optional()
        .describe("Optional notes about why this rating was given (e.g. 'thorough but missed the auth bug', 'great architecture suggestions')"),
}, async ({ model, rating, category, notes }) => {
    const result = rateLatestByModel(model, category, rating, notes);
    if (result.success) {
        return {
            content: [
                {
                    type: "text",
                    text: `Rated ${model} ${rating}/5${category ? ` for ${category}` : ""}${notes ? ` — "${notes}"` : ""}. Record: ${result.recordId}`,
                },
            ],
        };
    }
    else {
        return {
            content: [
                {
                    type: "text",
                    text: `No unrated consultation found for ${model}${category ? ` in category ${category}` : ""}. The model may not have been consulted recently, or all consultations have already been rated.`,
                },
            ],
            isError: true,
        };
    }
});
// --- Tool: get_model_rankings ---
server.tool("get_model_rankings", `View model performance rankings based on historical consultation data. Shows which models perform best for each task category, based on both automatic metrics (response rate, tool usage, token efficiency) and explicit ratings.

Use this to understand which models have historically performed well before choosing one for a consultation.`, {
    category: z
        .enum(TASK_CATEGORIES)
        .optional()
        .describe("Filter rankings to a specific task category. If omitted, shows all categories."),
    min_consultations: z
        .number()
        .optional()
        .describe("Minimum number of consultations required to appear in rankings. Default: 1"),
}, async ({ category, min_consultations }) => {
    const stats = getModelStats(category, min_consultations);
    const counts = getRecordCount();
    if (stats.length === 0) {
        return {
            content: [
                {
                    type: "text",
                    text: `No performance data yet${category ? ` for category "${category}"` : ""}. Consultations are automatically tracked — use consult_llm or consult_multiple to build up data, then rate responses with rate_response.`,
                },
            ],
        };
    }
    const output = {
        summary: {
            total_records: counts.total,
            rated_records: counts.rated,
            unique_models: counts.models,
            filter: category ?? "all categories",
        },
        rankings: stats.map((s, i) => ({
            rank: i + 1,
            model: s.model,
            category: s.category,
            composite_score: s.compositeScore,
            consultations: s.consultations,
            avg_rating: s.avgRating ? `${s.avgRating.toFixed(1)}/5 (${s.ratedCount} rated)` : "unrated",
            response_rate: `${(s.responseRate * 100).toFixed(0)}%`,
            avg_tool_calls: s.avgToolCalls.toFixed(1),
            avg_tokens: s.avgTokens,
            avg_duration_ms: s.avgDurationMs,
            avg_files_examined: s.avgFilesExamined,
        })),
    };
    return {
        content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
    };
});
// --- Tool: suggest_models ---
server.tool("suggest_models", `Get model recommendations for a specific task type based on historical performance data. Returns the top-performing models for the given category, ranked by composite score (a blend of explicit ratings, response rate, tool engagement, and token efficiency).

Use this before consulting a model to pick the best one for the job. If no performance data exists yet, falls back to general recommendations.`, {
    task: z
        .string()
        .describe("Description of the task (e.g. 'security review of auth code', 'debug a race condition'). Used to infer the task category."),
    category: z
        .enum(TASK_CATEGORIES)
        .optional()
        .describe("Explicit task category. If omitted, inferred from the task description."),
    count: z
        .number()
        .optional()
        .describe("Number of models to suggest. Default: 3"),
}, async ({ task, category, count }) => {
    const cat = category ?? inferCategory(task);
    const suggestions = suggestModelsForTask(cat, count);
    const counts = getRecordCount();
    if (suggestions.length === 0) {
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({
                        category: cat,
                        message: `No performance data for "${cat}" yet. ${counts.total > 0 ? `(${counts.total} total records exist in other categories)` : "Start consulting models to build up performance data."}`,
                        fallback_suggestion: "Try models known for strong tool use: google/gemini-2.5-flash, openai/gpt-4o, or deepseek/deepseek-r1",
                    }, null, 2),
                },
            ],
        };
    }
    return {
        content: [
            {
                type: "text",
                text: JSON.stringify({
                    task_description: task,
                    inferred_category: cat,
                    total_data_points: counts.total,
                    recommendations: suggestions.map((s, i) => ({
                        rank: i + 1,
                        model: s.model,
                        composite_score: s.score,
                        consultations: s.consultations,
                        avg_rating: s.avgRating ? `${s.avgRating.toFixed(1)}/5` : "unrated",
                    })),
                }, null, 2),
            },
        ],
    };
});
// --- MCP Resources ---
server.resource("models", "openrouter://models", { description: "Available OpenRouter models with pricing and capabilities", mimeType: "application/json" }, async () => {
    const models = await listModels();
    const formatted = models.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description ?? "",
        context_length: m.context_length,
        pricing: {
            prompt_per_1m: `$${(parseFloat(m.pricing?.prompt ?? "0") * 1_000_000).toFixed(2)}`,
            completion_per_1m: `$${(parseFloat(m.pricing?.completion ?? "0") * 1_000_000).toFixed(2)}`,
        },
        supports_tools: m.supported_parameters?.includes("tools") ?? false,
    }));
    return {
        contents: [
            {
                uri: "openrouter://models",
                text: JSON.stringify({ total: formatted.length, models: formatted }, null, 2),
                mimeType: "application/json",
            },
        ],
    };
});
// --- MCP Prompt Templates ---
server.prompt("code-review", "Specialized prompt for thorough code review by an external LLM", {
    focus_areas: z.string().optional().describe("Comma-separated areas to focus on (e.g. 'security,performance,readability')"),
}, ({ focus_areas }) => {
    const areas = focus_areas || "security, performance, error handling, readability, maintainability";
    return {
        messages: [
            {
                role: "user",
                content: {
                    type: "text",
                    text: `Perform a thorough code review. Use your tools to explore the codebase. Focus on: ${areas}.

For each finding, provide:
- Severity (critical/warning/suggestion)
- File path and line number
- Description of the issue
- Concrete fix or improvement

Start by exploring the project structure, then review the source files systematically.`,
                },
            },
        ],
    };
});
server.prompt("security-audit", "Specialized prompt for security-focused analysis", {
    scope: z.string().optional().describe("Files or directories to audit (e.g. 'src/api/' or 'auth.ts')"),
}, ({ scope }) => {
    const scopeNote = scope ? `Focus specifically on: ${scope}` : "Audit the entire codebase.";
    return {
        messages: [
            {
                role: "user",
                content: {
                    type: "text",
                    text: `You are a security expert performing a security audit. ${scopeNote}

Check for:
1. Injection vulnerabilities (SQL, command, XSS, template)
2. Authentication/authorization flaws
3. Sensitive data exposure (hardcoded secrets, logging PII)
4. Path traversal and file access issues
5. Insecure dependencies or configurations
6. Race conditions and TOCTOU bugs
7. Cryptographic weaknesses

For each finding, rate severity (Critical/High/Medium/Low) and provide a concrete remediation.`,
                },
            },
        ],
    };
});
server.prompt("architecture-review", "Specialized prompt for architecture and design analysis", {}, () => ({
    messages: [
        {
            role: "user",
            content: {
                type: "text",
                text: `Review the architecture and design of this codebase. Explore the project structure, read key files, and analyze:

1. Separation of concerns — are responsibilities well-divided?
2. Coupling and cohesion — are modules appropriately independent?
3. Scalability — what would break at 10x/100x scale?
4. Error handling patterns — consistent and robust?
5. Extensibility — how easy is it to add features?
6. Technical debt — what shortcuts or workarounds exist?

Provide specific architectural recommendations with trade-offs for each suggestion.`,
            },
        },
    ],
}));
server.prompt("bug-analysis", "Specialized prompt for debugging and root cause analysis", {
    error_message: z.string().optional().describe("The error message or symptoms"),
    context: z.string().optional().describe("Additional context about when/how the bug occurs"),
}, ({ error_message, context }) => {
    const parts = ["Investigate and diagnose this bug. Use your tools to search the codebase for relevant code."];
    if (error_message)
        parts.push(`\nError message: ${error_message}`);
    if (context)
        parts.push(`\nContext: ${context}`);
    parts.push(`
Your approach:
1. Search for the error message or related patterns in the codebase
2. Read the relevant source files
3. Trace the execution path that leads to the bug
4. Identify the root cause (not just symptoms)
5. Propose a specific fix with code changes`);
    return {
        messages: [
            {
                role: "user",
                content: { type: "text", text: parts.join("\n") },
            },
        ],
    };
});
// --- Start server ---
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("OpenRouter MCP server v2.0.0 running on stdio");
}
main().catch((e) => {
    console.error("Fatal error:", e);
    process.exit(1);
});
