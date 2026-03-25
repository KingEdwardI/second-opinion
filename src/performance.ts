import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

// --- Types ---

export type TaskCategory =
  | "code-review"
  | "security"
  | "architecture"
  | "debugging"
  | "refactoring"
  | "explanation"
  | "general";

export const TASK_CATEGORIES: TaskCategory[] = [
  "code-review",
  "security",
  "architecture",
  "debugging",
  "refactoring",
  "explanation",
  "general",
];

export interface PerformanceRecord {
  id: string;
  model: string;
  category: TaskCategory;
  timestamp: number;

  // Auto-tracked objective metrics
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

  // Consultation details for dashboard
  details?: {
    promptSummary: string; // first 200 chars of prompt
    responsePreview: string; // first 500 chars of response
    fullPrompt: string; // complete prompt text
    fullResponse: string; // complete response text
    systemPrompt?: string; // system prompt used
    costUsd: number | null; // actual cost in USD
    toolsUsed: string[]; // tool names invoked
    toolCallLog: string[]; // full tool call log with args
    filesRead: string[]; // file paths examined
    error?: string; // error message if consultation failed
    workingDirectory?: string;
  };

  // Optional explicit rating (1-5) from the calling LLM
  rating?: number;
  ratingNotes?: string;
}

export interface ModelStats {
  model: string;
  category: TaskCategory;
  consultations: number;
  avgRating: number | null; // null if no explicit ratings
  ratedCount: number;
  responseRate: number; // % of times it actually responded
  avgToolCalls: number;
  avgTokens: number;
  avgDurationMs: number;
  avgFilesExamined: number;
  // Composite score: weighted blend of available signals
  compositeScore: number;
}

interface PerformanceStore {
  version: number;
  records: PerformanceRecord[];
}

// --- Storage ---

const STORE_DIR = join(homedir(), ".second-opinion");
const STORE_PATH = join(STORE_DIR, "model-performance.json");

function ensureStoreDir(): void {
  if (!existsSync(STORE_DIR)) {
    mkdirSync(STORE_DIR, { recursive: true, mode: 0o700 });
  }
}

function loadStore(): PerformanceStore {
  ensureStoreDir();
  try {
    const raw = readFileSync(STORE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as PerformanceStore;

    // Validate structure
    if (!parsed || typeof parsed.version !== "number" || !Array.isArray(parsed.records)) {
      console.error("Performance store has invalid structure, resetting");
      return { version: 1, records: [] };
    }

    // Prune records older than 1 year
    const oneYearAgo = Date.now() - 365 * 24 * 60 * 60 * 1000;
    parsed.records = parsed.records.filter((r) => r.timestamp > oneYearAgo);

    return parsed;
  } catch {
    return { version: 1, records: [] };
  }
}

function saveStore(store: PerformanceStore): void {
  ensureStoreDir();
  writeFileSync(STORE_PATH, JSON.stringify(store, null, 2));
}

// --- Record Management ---

import { randomBytes } from "node:crypto";

function generateId(): string {
  return `${Date.now()}-${randomBytes(4).toString("hex")}`;
}

export function recordConsultation(
  model: string,
  category: TaskCategory,
  auto: PerformanceRecord["auto"],
  details?: PerformanceRecord["details"],
): string {
  const store = loadStore();
  const id = generateId();

  const record: PerformanceRecord = {
    id,
    model,
    category,
    timestamp: Date.now(),
    auto,
    details,
  };

  store.records.push(record);
  saveStore(store);
  return id;
}

export function rateConsultation(
  recordId: string,
  rating: number,
  notes?: string,
): boolean {
  const store = loadStore();
  const record = store.records.find((r) => r.id === recordId);
  if (!record) return false;

  record.rating = Math.max(1, Math.min(5, Math.round(rating)));
  if (notes) record.ratingNotes = notes;
  saveStore(store);
  return true;
}

// Rate by model+category for the most recent unrated consultation
export function rateLatestByModel(
  model: string,
  category: TaskCategory | undefined,
  rating: number,
  notes?: string,
): { success: boolean; recordId?: string } {
  const store = loadStore();

  // Find most recent unrated record for this model (and category if specified)
  const candidates = store.records
    .filter((r) => r.model === model && !r.rating && (!category || r.category === category))
    .sort((a, b) => b.timestamp - a.timestamp);

  if (candidates.length === 0) {
    return { success: false };
  }

  const record = candidates[0];
  record.rating = Math.max(1, Math.min(5, Math.round(rating)));
  if (notes) record.ratingNotes = notes;
  saveStore(store);
  return { success: true, recordId: record.id };
}

// --- Querying & Rankings ---

export function getModelStats(
  category?: TaskCategory,
  minConsultations?: number,
): ModelStats[] {
  const store = loadStore();
  const minCount = minConsultations ?? 1;

  // Group records by model+category
  const groups = new Map<string, PerformanceRecord[]>();
  for (const record of store.records) {
    if (category && record.category !== category) continue;
    const key = `${record.model}::${record.category}`;
    const list = groups.get(key) ?? [];
    list.push(record);
    groups.set(key, list);
  }

  const stats: ModelStats[] = [];

  for (const [key, records] of groups) {
    if (records.length < minCount) continue;

    const [model, cat] = key.split("::");
    const rated = records.filter((r) => r.rating !== undefined);
    const responded = records.filter((r) => r.auto.responded);

    const avgRating =
      rated.length > 0
        ? rated.reduce((sum, r) => sum + (r.rating ?? 0), 0) / rated.length
        : null;

    const avgToolCalls =
      records.reduce((sum, r) => sum + r.auto.toolCallCount, 0) / records.length;

    const avgTokens =
      records.reduce((sum, r) => sum + r.auto.totalTokens, 0) / records.length;

    const avgDurationMs =
      records.reduce((sum, r) => sum + r.auto.durationMs, 0) / records.length;

    const avgFilesExamined =
      records.reduce((sum, r) => sum + r.auto.filesExamined, 0) / records.length;

    const responseRate = records.length > 0 ? responded.length / records.length : 0;

    // Composite score (0-100 scale, always sums to 100 max)
    // With rating: rating(50) + response(25) + tools(15) + efficiency(10)
    // Without:     response(50) + tools(30) + efficiency(20)
    let composite = 0;

    if (avgRating !== null) {
      composite += (avgRating / 5) * 50;
      composite += responseRate * 25;
      const toolScore = Math.min(avgToolCalls / 5, 1);
      composite += toolScore * 15;
      const tokenEfficiency = avgTokens > 0 ? Math.min(1, 20000 / avgTokens) : 0;
      composite += tokenEfficiency * 10;
    } else {
      composite += responseRate * 50;
      const toolScore = Math.min(avgToolCalls / 5, 1);
      composite += toolScore * 30;
      const tokenEfficiency = avgTokens > 0 ? Math.min(1, 20000 / avgTokens) : 0;
      composite += tokenEfficiency * 20;
    }

    stats.push({
      model,
      category: cat as TaskCategory,
      consultations: records.length,
      avgRating,
      ratedCount: rated.length,
      responseRate,
      avgToolCalls,
      avgTokens: Math.round(avgTokens),
      avgDurationMs: Math.round(avgDurationMs),
      avgFilesExamined: Math.round(avgFilesExamined * 10) / 10,
      compositeScore: Math.round(composite * 10) / 10,
    });
  }

  // Sort by composite score descending
  stats.sort((a, b) => b.compositeScore - a.compositeScore);
  return stats;
}

export function suggestModelsForTask(
  category: TaskCategory,
  count?: number,
): { model: string; score: number; consultations: number; avgRating: number | null }[] {
  const stats = getModelStats(category);
  const limit = count ?? 3;

  return stats.slice(0, limit).map((s) => ({
    model: s.model,
    score: s.compositeScore,
    consultations: s.consultations,
    avgRating: s.avgRating,
  }));
}

// Infer task category from prompt text — counts keyword matches per category, returns best match
export function inferCategory(prompt: string): TaskCategory {
  const lower = prompt.toLowerCase();

  const patterns: [RegExp, TaskCategory, number][] = [
    [/\b(security|vulnerab|injection|xss|exploit|cve|owasp|audit)\b/g, "security", 0],
    [/\b(code review|review.*code|code quality|lint|smell)\b/g, "code-review", 0],
    [/\b(architect|design|structure|pattern|scalab|coupling|cohesion)\b/g, "architecture", 0],
    [/\b(bug|debug|error|fix|issue|crash|trace|diagnos)\b/g, "debugging", 0],
    [/\b(refactor|clean up|simplif|extract|rename|reorganiz)\b/g, "refactoring", 0],
    [/\b(explain|understand|how does|what does|why does|walk me through)\b/g, "explanation", 0],
  ];

  let bestCategory: TaskCategory = "general";
  let bestCount = 0;

  for (const [pattern, category] of patterns) {
    const matches = lower.match(pattern);
    const count = matches?.length ?? 0;
    if (count > bestCount) {
      bestCount = count;
      bestCategory = category;
    }
  }

  return bestCategory;
}

// Get raw record count for summary
export function getRecordCount(): { total: number; rated: number; models: number } {
  const store = loadStore();
  const models = new Set(store.records.map((r) => r.model));
  return {
    total: store.records.length,
    rated: store.records.filter((r) => r.rating !== undefined).length,
    models: models.size,
  };
}

// --- Dashboard Queries ---

export function getAllRecords(): PerformanceRecord[] {
  return loadStore().records;
}

export function getHistory(options?: {
  model?: string;
  category?: TaskCategory;
  limit?: number;
  offset?: number;
}): { records: PerformanceRecord[]; total: number } {
  const store = loadStore();
  let records = store.records.slice().sort((a, b) => b.timestamp - a.timestamp);

  if (options?.model) {
    records = records.filter((r) => r.model === options.model);
  }
  if (options?.category) {
    records = records.filter((r) => r.category === options.category);
  }

  const total = records.length;
  const offset = options?.offset ?? 0;
  const limit = options?.limit ?? 50;
  records = records.slice(offset, offset + limit);

  return { records, total };
}

export function getCostOverTime(days?: number): { date: string; cost: number; count: number }[] {
  const store = loadStore();
  const cutoff = days ? Date.now() - days * 24 * 60 * 60 * 1000 : 0;

  const byDay = new Map<string, { cost: number; count: number }>();

  for (const record of store.records) {
    if (record.timestamp < cutoff) continue;
    const date = new Date(record.timestamp).toISOString().split("T")[0];
    const existing = byDay.get(date) ?? { cost: 0, count: 0 };
    existing.cost += record.details?.costUsd ?? 0;
    existing.count += 1;
    byDay.set(date, existing);
  }

  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, data]) => ({ date, ...data }));
}

export function getCategoryBreakdown(): { category: string; count: number; avgScore: number }[] {
  const store = loadStore();
  const groups = new Map<string, { count: number; scores: number[] }>();

  for (const record of store.records) {
    const existing = groups.get(record.category) ?? { count: 0, scores: [] };
    existing.count += 1;
    if (record.rating) existing.scores.push(record.rating);
    groups.set(record.category, existing);
  }

  return [...groups.entries()]
    .map(([category, data]) => ({
      category,
      count: data.count,
      avgScore: data.scores.length > 0
        ? Math.round((data.scores.reduce((a, b) => a + b, 0) / data.scores.length) * 10) / 10
        : 0,
    }))
    .sort((a, b) => b.count - a.count);
}

export function getDashboardSummary(): {
  totalConsultations: number;
  totalSpend: number;
  uniqueModels: number;
  ratedCount: number;
  avgRating: number | null;
  topModel: { model: string; score: number } | null;
  recentActivity: number; // consultations in last 7 days
} {
  const store = loadStore();
  const records = store.records;
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;

  const totalSpend = records.reduce((sum, r) => sum + (r.details?.costUsd ?? 0), 0);
  const uniqueModels = new Set(records.map((r) => r.model)).size;
  const rated = records.filter((r) => r.rating !== undefined);
  const avgRating = rated.length > 0
    ? Math.round((rated.reduce((sum, r) => sum + (r.rating ?? 0), 0) / rated.length) * 10) / 10
    : null;
  const recentActivity = records.filter((r) => r.timestamp > sevenDaysAgo).length;

  const stats = getModelStats();
  const topModel = stats.length > 0 ? { model: stats[0].model, score: stats[0].compositeScore } : null;

  return {
    totalConsultations: records.length,
    totalSpend: Math.round(totalSpend * 10000) / 10000,
    uniqueModels,
    ratedCount: rated.length,
    avgRating,
    topModel,
    recentActivity,
  };
}

export const STORE_PATH_EXPORT = STORE_PATH;
