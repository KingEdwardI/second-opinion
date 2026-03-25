export type TaskCategory = "code-review" | "security" | "architecture" | "debugging" | "refactoring" | "explanation" | "general";
export declare const TASK_CATEGORIES: TaskCategory[];
export interface PerformanceRecord {
    id: string;
    model: string;
    category: TaskCategory;
    timestamp: number;
    auto: {
        responded: boolean;
        toolCallCount: number;
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        durationMs: number;
        stoppedByBudget: boolean;
        filesExamined: number;
    };
    details?: {
        promptSummary: string;
        responsePreview: string;
        fullPrompt: string;
        fullResponse: string;
        systemPrompt?: string;
        costUsd: number | null;
        toolsUsed: string[];
        toolCallLog: string[];
        filesRead: string[];
        error?: string;
        workingDirectory?: string;
    };
    rating?: number;
    ratingNotes?: string;
}
export interface ModelStats {
    model: string;
    category: TaskCategory;
    consultations: number;
    avgRating: number | null;
    ratedCount: number;
    responseRate: number;
    avgToolCalls: number;
    avgTokens: number;
    avgDurationMs: number;
    avgFilesExamined: number;
    compositeScore: number;
}
export declare function recordConsultation(model: string, category: TaskCategory, auto: PerformanceRecord["auto"], details?: PerformanceRecord["details"]): string;
export declare function rateConsultation(recordId: string, rating: number, notes?: string): boolean;
export declare function rateLatestByModel(model: string, category: TaskCategory | undefined, rating: number, notes?: string): {
    success: boolean;
    recordId?: string;
};
export declare function getModelStats(category?: TaskCategory, minConsultations?: number): ModelStats[];
export declare function suggestModelsForTask(category: TaskCategory, count?: number): {
    model: string;
    score: number;
    consultations: number;
    avgRating: number | null;
}[];
export declare function inferCategory(prompt: string): TaskCategory;
export declare function getRecordCount(): {
    total: number;
    rated: number;
    models: number;
};
export declare function getAllRecords(): PerformanceRecord[];
export declare function getHistory(options?: {
    model?: string;
    category?: TaskCategory;
    limit?: number;
    offset?: number;
}): {
    records: PerformanceRecord[];
    total: number;
};
export declare function getCostOverTime(days?: number): {
    date: string;
    cost: number;
    count: number;
}[];
export declare function getCategoryBreakdown(): {
    category: string;
    count: number;
    avgScore: number;
}[];
export declare function getDashboardSummary(): {
    totalConsultations: number;
    totalSpend: number;
    uniqueModels: number;
    ratedCount: number;
    avgRating: number | null;
    topModel: {
        model: string;
        score: number;
    } | null;
    recentActivity: number;
};
export declare const STORE_PATH_EXPORT: string;
