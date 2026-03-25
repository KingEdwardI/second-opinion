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
export declare function listModels(): Promise<OpenRouterModel[]>;
export declare function getModelPricing(modelId: string): Promise<{
    promptPer1M: number;
    completionPer1M: number;
} | null>;
export declare function chatCompletion(model: string, messages: ChatMessage[], tools?: ToolDefinition[]): Promise<{
    message: ChatMessage;
    usage: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
    };
}>;
