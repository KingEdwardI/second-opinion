import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, realpathSync } from "node:fs";
import { resolve, join, normalize, relative } from "node:path";
import type { ToolDefinition } from "./openrouter.js";

// --- Citation Tracking ---

export interface Citation {
  tool: string;
  path: string;
  lines?: string;
}

// Per-run citation context — set before each agent loop, used by tool execution
let activeCitations: Citation[] = [];

export function createCitationContext(): Citation[] {
  const ctx: Citation[] = [];
  activeCitations = ctx;
  return ctx;
}

export function getCitationsFromContext(ctx: Citation[]): Citation[] {
  return [...ctx];
}

// Legacy compat
export function resetCitations(): void {
  activeCitations = [];
}

export function getCitations(): Citation[] {
  return [...activeCitations];
}

// --- Project Type Detection ---

export function detectProjectType(dir: string): string {
  try {
    const files = readdirSync(dir);
    if (files.includes("package.json")) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf-8"));
        const deps = { ...pkg.dependencies, ...pkg.devDependencies };
        if (deps?.react || deps?.next) return "react/next.js";
        if (deps?.vue) return "vue";
        if (deps?.angular) return "angular";
        if (deps?.express || deps?.fastify || deps?.koa) return "node.js backend";
        return "node.js/typescript";
      } catch {
        return "node.js";
      }
    }
    if (files.includes("pyproject.toml") || files.includes("setup.py") || files.includes("requirements.txt")) return "python";
    if (files.includes("Cargo.toml")) return "rust";
    if (files.includes("go.mod")) return "go";
    if (files.includes("pom.xml") || files.includes("build.gradle")) return "java";
    if (files.includes("Gemfile")) return "ruby";
    if (files.includes("Package.swift")) return "swift";
  } catch {
    // ignore
  }
  return "unknown";
}

// --- Sandbox & Safety ---

let sandboxRoot: string = process.cwd();

export function setSandboxRoot(dir: string): void {
  sandboxRoot = resolve(dir);
}

function resolvedSandboxRoot(): string {
  try {
    return realpathSync(sandboxRoot);
  } catch {
    return normalize(resolve(sandboxRoot));
  }
}

function isPathWithinSandbox(targetPath: string): boolean {
  const root = resolvedSandboxRoot();
  // Resolve symlinks to get the true filesystem path
  let real: string;
  try {
    real = realpathSync(targetPath);
  } catch {
    // Path doesn't exist yet — fall back to normalize (for search patterns, etc.)
    real = normalize(resolve(sandboxRoot, targetPath));
  }
  return real === root || real.startsWith(root + "/");
}

function safePath(userPath: string): string {
  const resolved = resolve(sandboxRoot, userPath);
  if (!isPathWithinSandbox(resolved)) {
    throw new Error(`Path '${userPath}' resolves outside sandbox root '${sandboxRoot}'`);
  }
  return resolved;
}

// Whitelisted read-only commands — no interpreters (node/python removed)
const ALLOWED_COMMANDS = new Set([
  "ls", "find", "fd", "tree",
  "cat", "head", "tail", "wc", "file",
  "rg", "grep", "ag",
  "which", "whereis", "type",
  "pwd", "echo", "env", "printenv",
  "git", "date", "uname", "df", "du",
  "jq", "yq", "sort", "uniq", "cut", "tr", "diff", "comm",
  "stat", "md5sum", "shasum", "sha256sum",
]);

// Git subcommands that are safe (read-only)
const SAFE_GIT_SUBCOMMANDS = new Set([
  "log", "diff", "status", "show", "branch", "tag",
  "blame", "shortlog", "describe", "rev-parse", "ls-files",
  "ls-tree", "cat-file", "reflog",
]);

// Shell metacharacters that indicate injection attempts
const SHELL_METACHAR_PATTERN = /[;&|`$(){}!<>\n\\]/;

function parseCommand(cmd: string): { program: string; args: string[] } | string {
  const trimmed = cmd.trim();
  // Split on whitespace, respecting simple single/double quotes
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (/\s/.test(ch) && !inSingle && !inDouble) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) tokens.push(current);

  if (inSingle || inDouble) return "Unclosed quote in command";
  if (tokens.length === 0) return "Empty command";

  const program = tokens[0];
  const args = tokens.slice(1);

  if (!ALLOWED_COMMANDS.has(program)) {
    return `Command '${program}' is not in the allowed list. Allowed: ${[...ALLOWED_COMMANDS].join(", ")}`;
  }

  // Check for shell metacharacters in each argument (injection attempt)
  for (const arg of args) {
    if (SHELL_METACHAR_PATTERN.test(arg)) {
      return `Argument '${arg}' contains disallowed shell metacharacters`;
    }
  }

  // Git: only allow read-only subcommands
  if (program === "git") {
    const subcommand = args[0];
    if (!subcommand || !SAFE_GIT_SUBCOMMANDS.has(subcommand)) {
      return `Git subcommand '${subcommand}' is not allowed. Allowed: ${[...SAFE_GIT_SUBCOMMANDS].join(", ")}`;
    }
  }

  return { program, args };
}

// --- Tool Definitions ---

export function getAgentToolDefinitions(): ToolDefinition[] {
  return [
    {
      type: "function",
      function: {
        name: "read_file",
        description:
          "Read the contents of a file at the given path (must be within the project directory). Returns the file content as a string. Use this to examine source code, configuration files, documentation, etc.",
        parameters: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "File path to read (relative to project root or absolute within project)",
            },
            start_line: {
              type: "number",
              description: "Optional start line (1-based). If omitted, reads from beginning.",
            },
            end_line: {
              type: "number",
              description: "Optional end line (1-based, inclusive). If omitted, reads to end.",
            },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "list_directory",
        description:
          "List files and directories at the given path (must be within the project directory). Returns names with type indicators (/ for directories). Use this to explore project structure.",
        parameters: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Directory path to list (relative to project root or absolute within project)",
            },
            recursive: {
              type: "boolean",
              description: "If true, list recursively (max 3 levels deep). Default false.",
            },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "search_files",
        description:
          "Search for files matching a glob pattern within the project directory. Returns matching file paths.",
        parameters: {
          type: "object",
          properties: {
            pattern: {
              type: "string",
              description: "Glob pattern (e.g. '**/*.ts', 'src/**/*.test.js')",
            },
            directory: {
              type: "string",
              description: "Subdirectory to search from (relative to project root). Defaults to project root.",
            },
          },
          required: ["pattern"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "grep",
        description:
          "Search file contents using a regex pattern (ripgrep-style) within the project directory. Returns matching lines with file paths and line numbers.",
        parameters: {
          type: "object",
          properties: {
            pattern: {
              type: "string",
              description: "Regex pattern to search for",
            },
            directory: {
              type: "string",
              description: "Subdirectory to search in (relative to project root). Defaults to project root.",
            },
            file_pattern: {
              type: "string",
              description: "Optional glob to filter files (e.g. '*.ts')",
            },
            case_insensitive: {
              type: "boolean",
              description: "Case insensitive search. Default false.",
            },
            context_lines: {
              type: "number",
              description: "Number of context lines before and after each match. Default 2.",
            },
            max_results: {
              type: "number",
              description: "Max number of matches to return. Default 50.",
            },
          },
          required: ["pattern"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_command",
        description: `Run a read-only shell command within the project directory. Only whitelisted commands are allowed: ${[...ALLOWED_COMMANDS].join(", ")}. Git is limited to read-only subcommands (log, diff, status, show, branch, blame, etc). Shell metacharacters (;, &, |, backticks, $, etc.) are blocked. Use this for things like checking git history, finding files, inspecting environment, etc.`,
        parameters: {
          type: "object",
          properties: {
            command: {
              type: "string",
              description: "The shell command to run (no pipes, redirects, or chaining)",
            },
            cwd: {
              type: "string",
              description: "Working directory (relative to project root). Defaults to project root.",
            },
          },
          required: ["command"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "semantic_search",
        description:
          "Search for code or concepts semantically within the project directory. Combines filename matching, content grep, and structural analysis to find relevant code even when you don't know exact names.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description:
                "Natural language description of what you're looking for (e.g. 'authentication middleware', 'database connection setup', 'error handling for API calls')",
            },
            directory: {
              type: "string",
              description: "Subdirectory to search in (relative to project root). Defaults to project root.",
            },
            file_types: {
              type: "string",
              description: "Comma-separated file extensions to search (e.g. 'ts,js,py'). Default: all files.",
            },
          },
          required: ["query"],
        },
      },
    },
  ];
}

// --- Tool Execution ---

function execReadFile(args: { path: string; start_line?: number; end_line?: number }): string {
  try {
    const absPath = safePath(args.path);
    const content = readFileSync(absPath, "utf-8");
    const lines = content.split("\n");

    const start = (args.start_line ?? 1) - 1;
    const end = args.end_line ?? lines.length;
    const slice = lines.slice(start, end);

    activeCitations.push({
      tool: "read_file",
      path: args.path,
      lines: `${start + 1}-${end}`,
    });

    return slice.map((line, i) => `${start + i + 1}: ${line}`).join("\n");
  } catch (e: unknown) {
    return `Error reading file: ${(e as Error).message}`;
  }
}

function execListDirectory(args: { path: string; recursive?: boolean }): string {
  try {
    const absPath = safePath(args.path);
    const entries: string[] = [];

    function listDir(dir: string, depth: number) {
      const items = readdirSync(dir);
      for (const item of items) {
        if (item === ".git" || item === "node_modules") continue;
        const fullPath = join(dir, item);
        const rel = relative(absPath, fullPath) || item;
        try {
          const st = statSync(fullPath);
          if (st.isDirectory()) {
            entries.push(`${rel}/`);
            if (args.recursive && depth < 3) {
              listDir(fullPath, depth + 1);
            }
          } else {
            entries.push(rel);
          }
        } catch {
          entries.push(`${rel} (inaccessible)`);
        }
      }
    }

    listDir(absPath, 0);
    return entries.join("\n") || "(empty directory)";
  } catch (e: unknown) {
    return `Error listing directory: ${(e as Error).message}`;
  }
}

function execSearchFiles(args: { pattern: string; directory?: string }): string {
  try {
    const dir = safePath(args.directory ?? ".");

    // Sanitize pattern — only allow glob-safe characters
    const pattern = args.pattern.replace(/[^a-zA-Z0-9_.*?/\-\[\]{}]/g, "");

    try {
      const result = execFileSync("fd", ["--glob", pattern, dir, "--max-results", "100"], {
        timeout: 10000,
        encoding: "utf-8",
      });
      return result.trim() || "No matches found";
    } catch {
      const result = execFileSync("find", [dir, "-name", pattern, "-maxdepth", "8"], {
        timeout: 10000,
        encoding: "utf-8",
      });
      return result.trim() || "No matches found";
    }
  } catch (e: unknown) {
    return `Error searching files: ${(e as Error).message}`;
  }
}

function execGrep(args: {
  pattern: string;
  directory?: string;
  file_pattern?: string;
  case_insensitive?: boolean;
  context_lines?: number;
  max_results?: number;
}): string {
  try {
    const dir = safePath(args.directory ?? ".");
    const rgArgs: string[] = ["-n", "--color=never"];

    if (args.case_insensitive) rgArgs.push("-i");

    const ctx = args.context_lines ?? 2;
    rgArgs.push("-C", String(ctx));

    const max = args.max_results ?? 50;
    rgArgs.push("-m", String(max));

    if (args.file_pattern) {
      // Sanitize glob pattern
      const glob = args.file_pattern.replace(/[^a-zA-Z0-9_.*?/\-\[\]{}]/g, "");
      rgArgs.push("--glob", glob);
    }

    rgArgs.push("--", args.pattern, dir);

    const result = execFileSync("rg", rgArgs, {
      timeout: 15000,
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    });
    return result.trim() || "No matches found";
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    if (err.status === 1) return "No matches found";
    return `Error in grep: ${err.message ?? "Unknown error"}`;
  }
}

function execRunCommand(args: { command: string; cwd?: string }): string {
  const parsed = parseCommand(args.command);
  if (typeof parsed === "string") return `Blocked: ${parsed}`;

  try {
    const cwd = safePath(args.cwd ?? ".");
    const result = execFileSync(parsed.program, parsed.args, {
      cwd,
      timeout: 30000,
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    });
    return result.trim() || "(no output)";
  } catch (e: unknown) {
    const err = e as { stderr?: string; message?: string };
    return `Command error: ${err.stderr || err.message || "Unknown error"}`;
  }
}

function execSemanticSearch(args: { query: string; directory?: string; file_types?: string }): string {
  const dir = safePath(args.directory ?? ".");
  const results: string[] = [];

  // Extract keywords from the query for searching
  const keywords = args.query
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, "")
    .split(/\s+/)
    .filter(
      (w) =>
        w.length > 2 &&
        !["the", "and", "for", "with", "that", "this", "from", "are", "was", "how", "what", "where"].includes(w),
    );

  const globArgs: string[] = [];
  if (args.file_types) {
    for (const t of args.file_types.split(",")) {
      const ext = t.trim().replace(/[^a-zA-Z0-9]/g, "");
      if (ext) {
        globArgs.push("--glob", `*.${ext}`);
      }
    }
  }

  // 1. Search filenames for relevant terms
  results.push("=== Relevant Files ===");
  for (const keyword of keywords.slice(0, 5)) {
    try {
      const found = execFileSync("fd", ["--type", "f", keyword, dir, "--max-results", "10"], {
        timeout: 5000,
        encoding: "utf-8",
      }).trim();
      if (found) results.push(found);
    } catch {
      // fd not found or no matches
    }
  }

  // 2. Grep for keyword combinations
  results.push("\n=== Content Matches ===");
  for (const keyword of keywords.slice(0, 5)) {
    try {
      const rgArgs = ["-n", "--color=never", "-C", "1", "-m", "10", "-i", ...globArgs, "--", keyword, dir];
      const found = execFileSync("rg", rgArgs, {
        timeout: 10000,
        encoding: "utf-8",
        maxBuffer: 512 * 1024,
      }).trim();
      if (found) {
        results.push(`--- "${keyword}" ---`);
        results.push(found);
      }
    } catch {
      // no matches
    }
  }

  // 3. Look for structural patterns (function/class/interface definitions)
  results.push("\n=== Structural Matches ===");
  for (const keyword of keywords.slice(0, 3)) {
    const pat = `(function|class|interface|type|const|export|def|module)\\s+\\w*${keyword}\\w*`;
    try {
      const rgArgs = ["-n", "--color=never", "-m", "15", "-i", ...globArgs, "--", pat, dir];
      const found = execFileSync("rg", rgArgs, {
        timeout: 5000,
        encoding: "utf-8",
        maxBuffer: 256 * 1024,
      }).trim();
      if (found) results.push(found);
    } catch {
      // no matches
    }
  }

  const output = results.join("\n").trim();
  return output || "No relevant results found";
}

export function executeAgentTool(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case "read_file":
      return execReadFile(args as Parameters<typeof execReadFile>[0]);
    case "list_directory":
      return execListDirectory(args as Parameters<typeof execListDirectory>[0]);
    case "search_files":
      return execSearchFiles(args as Parameters<typeof execSearchFiles>[0]);
    case "grep":
      return execGrep(args as Parameters<typeof execGrep>[0]);
    case "run_command":
      return execRunCommand(args as Parameters<typeof execRunCommand>[0]);
    case "semantic_search":
      return execSemanticSearch(args as Parameters<typeof execSemanticSearch>[0]);
    default:
      return `Unknown tool: ${name}`;
  }
}
