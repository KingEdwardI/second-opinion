import { chatCompletion } from "./openrouter.js";
import { getAgentToolDefinitions, executeAgentTool, setSandboxRoot, createCitationContext, getCitationsFromContext } from "./agent-tools.js";
const MAX_TURNS = 50;
export async function runAgentLoop(model, systemPrompt, userPrompt, workingDirectory, options) {
    const startTime = Date.now();
    // Set sandbox root — all file operations are confined to this directory
    setSandboxRoot(workingDirectory);
    // Create isolated citation context for this agent run
    const citationCtx = createCitationContext();
    const messages = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
    ];
    const tools = getAgentToolDefinitions();
    let turns = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    const toolCallLog = [];
    let stoppedByBudget = false;
    while (turns < MAX_TURNS) {
        turns++;
        const result = await chatCompletion(model, messages, tools);
        promptTokens += result.usage?.prompt_tokens ?? 0;
        completionTokens += result.usage?.completion_tokens ?? 0;
        totalTokens += result.usage?.total_tokens ?? 0;
        const assistantMsg = result.message;
        messages.push(assistantMsg);
        // Check token budget
        if (options?.maxTokenBudget && totalTokens >= options.maxTokenBudget) {
            stoppedByBudget = true;
            const response = assistantMsg.content ?? "(consultation stopped — token budget reached)";
            return {
                response,
                model,
                turns,
                promptTokens,
                completionTokens,
                totalTokens,
                toolCalls: toolCallLog,
                citations: getCitationsFromContext(citationCtx),
                stoppedByBudget,
                durationMs: Date.now() - startTime,
            };
        }
        // If no tool calls, we have the final response
        if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
            return {
                response: assistantMsg.content ?? "(no response)",
                model,
                turns,
                promptTokens,
                completionTokens,
                totalTokens,
                toolCalls: toolCallLog,
                citations: getCitationsFromContext(citationCtx),
                stoppedByBudget,
                durationMs: Date.now() - startTime,
            };
        }
        // Execute each tool call, deduplicating within this turn
        const turnCache = new Map();
        for (const toolCall of assistantMsg.tool_calls) {
            const fnName = toolCall.function.name;
            let args;
            try {
                args = JSON.parse(toolCall.function.arguments);
            }
            catch (parseErr) {
                const errorMsg = `Error: Failed to parse tool arguments as JSON: ${parseErr.message}`;
                toolCallLog.push(`${fnName}(<invalid JSON>)`);
                messages.push({
                    role: "tool",
                    content: errorMsg,
                    tool_call_id: toolCall.id,
                });
                continue;
            }
            const callKey = `${fnName}:${JSON.stringify(args)}`;
            const cached = turnCache.get(callKey);
            if (cached !== undefined) {
                // Duplicate call — return cached result without re-executing
                toolCallLog.push(`${fnName}(${JSON.stringify(args)}) [dedup]`);
                messages.push({
                    role: "tool",
                    content: cached,
                    tool_call_id: toolCall.id,
                });
                continue;
            }
            toolCallLog.push(`${fnName}(${JSON.stringify(args)})`);
            const toolResult = executeAgentTool(fnName, args);
            turnCache.set(callKey, toolResult);
            messages.push({
                role: "tool",
                content: toolResult,
                tool_call_id: toolCall.id,
            });
        }
    }
    // Hit max turns - find last assistant message with actual content (not tool-call messages)
    const lastAssistant = messages
        .filter((m) => m.role === "assistant" && m.content && !m.tool_calls?.length)
        .pop();
    return {
        response: lastAssistant?.content ?? "(agent reached max turns without a final response)",
        model,
        turns,
        promptTokens,
        completionTokens,
        totalTokens,
        toolCalls: toolCallLog,
        citations: getCitationsFromContext(citationCtx),
        stoppedByBudget,
        durationMs: Date.now() - startTime,
    };
}
