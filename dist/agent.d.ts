import { type Citation } from "./agent-tools.js";
export interface ConsultResult {
    response: string;
    model: string;
    turns: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    toolCalls: string[];
    citations: Citation[];
    stoppedByBudget: boolean;
    durationMs: number;
}
export interface AgentOptions {
    maxTokenBudget?: number;
}
export declare function runAgentLoop(model: string, systemPrompt: string, userPrompt: string, workingDirectory: string, options?: AgentOptions): Promise<ConsultResult>;
