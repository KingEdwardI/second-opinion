import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Import from parent package's compiled output
const performance = require("../dist/performance.js");

const app = express();
const PORT = process.env.PORT || 3456;

// Serve static files
app.use(express.static(join(__dirname, "public")));

// --- API Routes ---

app.get("/api/summary", (_req, res) => {
  res.json(performance.getDashboardSummary());
});

app.get("/api/rankings", (req, res) => {
  const category = req.query.category || undefined;
  const min = req.query.min ? parseInt(req.query.min, 10) : undefined;
  res.json(performance.getModelStats(category, min));
});

app.get("/api/history", (req, res) => {
  const options = {};
  if (req.query.model) options.model = req.query.model;
  if (req.query.category) options.category = req.query.category;
  if (req.query.limit) options.limit = parseInt(req.query.limit, 10);
  if (req.query.offset) options.offset = parseInt(req.query.offset, 10);
  res.json(performance.getHistory(options));
});

app.get("/api/costs", (req, res) => {
  const days = req.query.days ? parseInt(req.query.days, 10) : 30;
  res.json(performance.getCostOverTime(days));
});

app.get("/api/categories", (_req, res) => {
  res.json(performance.getCategoryBreakdown());
});

// Paginated records — strips full prompt/response to avoid multi-MB transfers
app.get("/api/records", (req, res) => {
  const limit = req.query.limit ? parseInt(req.query.limit, 10) : 100;
  const offset = req.query.offset ? parseInt(req.query.offset, 10) : 0;
  const all = performance.getAllRecords();

  const page = all.slice(offset, offset + limit).map((r) => ({
    ...r,
    details: r.details
      ? {
          ...r.details,
          fullPrompt: undefined,
          fullResponse: undefined,
          promptSummary: r.details.promptSummary || r.details.fullPrompt?.slice(0, 200),
          responsePreview: r.details.responsePreview || r.details.fullResponse?.slice(0, 500),
        }
      : undefined,
  }));

  res.json({ records: page, total: all.length });
});

// Full detail for a single record (for expanded view)
app.get("/api/records/:id", (req, res) => {
  const all = performance.getAllRecords();
  const record = all.find((r) => r.id === req.params.id);
  if (!record) return res.status(404).json({ error: "Record not found" });
  res.json(record);
});

app.get("/api/suggest", (req, res) => {
  const category = req.query.category || "general";
  const count = req.query.count ? parseInt(req.query.count, 10) : 3;
  res.json(performance.suggestModelsForTask(category, count));
});

app.listen(PORT, () => {
  console.log(`Second Opinion Dashboard running at http://localhost:${PORT}`);
});
