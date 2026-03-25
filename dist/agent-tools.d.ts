import type { ToolDefinition } from "./openrouter.js";
export interface Citation {
    tool: string;
    path: string;
    lines?: string;
}
export declare function createCitationContext(): Citation[];
export declare function getCitationsFromContext(ctx: Citation[]): Citation[];
export declare function resetCitations(): void;
export declare function getCitations(): Citation[];
export declare function detectProjectType(dir: string): string;
export declare function setSandboxRoot(dir: string): void;
export declare function getAgentToolDefinitions(): ToolDefinition[];
export declare function executeAgentTool(name: string, args: Record<string, unknown>): string;
