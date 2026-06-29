// @mca/tools-node — out-of-the-box tool implementations for Node/Bun hosts
// (servers, desktops, Raspberry Pi). Built on @mca/core's `defineTool`.
//
// Design rules:
//  - Every `call` catches its own errors and returns a *clear, corrective*
//    string. We never throw a bare exception out of a tool: the model should be
//    able to read the message and fix its next call.
//  - Node builtins + Bun globals are fair game (this is the Node adapter).
//  - Zero npm runtime dependencies.

import { defineTool } from "@mca/core";
import type { Tool, ToolContext } from "@mca/core";
import {
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Options accepted by {@link createNodeTools}. */
export interface NodeToolsOptions {
  /** Default working directory used when a tool's `ctx.cwd` is not set. */
  cwd?: string;
}

/** Extract a human-readable message from an unknown thrown value. */
function errMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

/** Resolve a (possibly relative) path against the effective working directory. */
function resolvePath(filePath: string, ctx: ToolContext, fallbackCwd?: string): string {
  if (isAbsolute(filePath)) return filePath;
  const base = ctx.cwd ?? fallbackCwd ?? safeCwd();
  return resolve(base, filePath);
}

/** Effective base directory for a tool invocation. */
function baseDir(ctx: ToolContext, fallbackCwd?: string): string {
  return ctx.cwd ?? fallbackCwd ?? safeCwd();
}

/** `process.cwd()` with a defensive fallback. */
function safeCwd(): string {
  try {
    return process.cwd();
  } catch {
    return ".";
  }
}

/** True if `node:fs/promises.stat` resolves (i.e. the path exists). */
async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

// Cap how much output we surface so a runaway command/file can't blow up the
// context window. The model can request narrower scopes if truncated.
const MAX_OUTPUT_CHARS = 60_000;

function truncate(text: string, label: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  const head = text.slice(0, MAX_OUTPUT_CHARS);
  return `${head}\n\n[${label} truncated: showed ${MAX_OUTPUT_CHARS} of ${text.length} chars. Use a narrower scope (offset/limit, a more specific pattern, or a tighter path) to see the rest.]`;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

interface ReadInput {
  file_path: string;
  offset?: number;
  limit?: number;
}

function makeReadTool(opts: NodeToolsOptions): Tool<ReadInput> {
  return defineTool({
    name: "Read",
    description:
      "Read a text file from the local filesystem. Output is line-numbered " +
      "(1-based) so you can reference exact lines. Use `offset` (1-based start " +
      "line) and `limit` (max lines) for large files.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description: "Path to the file. Absolute, or relative to the working directory.",
        },
        offset: {
          type: "number",
          description: "1-based line number to start reading from (optional).",
        },
        limit: {
          type: "number",
          description: "Maximum number of lines to read (optional).",
        },
      },
      required: ["file_path"],
    },
  }).implement<ReadInput>(async (input, ctx) => {
    if (!input || typeof input.file_path !== "string" || input.file_path.length === 0) {
      return "Error: `file_path` is required and must be a non-empty string.";
    }
    const full = resolvePath(input.file_path, ctx, opts.cwd);
    let content: string;
    try {
      content = await readFile(full, "utf8");
    } catch (e) {
      if (await pathExists(full)) {
        return `Error: could not read "${full}": ${errMessage(e)}. It may be a directory or a binary/unreadable file.`;
      }
      return `Error: file not found: "${full}". Check the path (it is resolved relative to the working directory when not absolute).`;
    }

    const lines = content.split("\n");
    // Avoid a phantom trailing empty line for files ending in "\n".
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();

    let start = 1;
    if (input.offset !== undefined) {
      if (!Number.isInteger(input.offset) || input.offset < 1) {
        return "Error: `offset` must be an integer >= 1 (it is a 1-based line number).";
      }
      start = input.offset;
    }
    if (start > lines.length) {
      return `Error: offset ${start} is past end of file (file has ${lines.length} line(s)).`;
    }

    let end = lines.length;
    if (input.limit !== undefined) {
      if (!Number.isInteger(input.limit) || input.limit < 1) {
        return "Error: `limit` must be an integer >= 1.";
      }
      end = Math.min(lines.length, start - 1 + input.limit);
    }

    if (content.length === 0) {
      return "(file is empty)";
    }

    const width = String(end).length;
    const numbered: string[] = [];
    for (let i = start; i <= end; i++) {
      const lineNo = String(i).padStart(width, " ");
      numbered.push(`${lineNo}\t${lines[i - 1]}`);
    }
    return truncate(numbered.join("\n"), "Read output");
  });
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

interface WriteInput {
  file_path: string;
  content: string;
}

function makeWriteTool(opts: NodeToolsOptions): Tool<WriteInput> {
  return defineTool({
    name: "Write",
    description:
      "Write text to a file, overwriting any existing content. Parent " +
      "directories are created automatically if needed.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description: "Path to write. Absolute, or relative to the working directory.",
        },
        content: { type: "string", description: "Full file contents to write." },
      },
      required: ["file_path", "content"],
    },
  }).implement<WriteInput>(async (input, ctx) => {
    if (!input || typeof input.file_path !== "string" || input.file_path.length === 0) {
      return "Error: `file_path` is required and must be a non-empty string.";
    }
    if (typeof input.content !== "string") {
      return "Error: `content` is required and must be a string.";
    }
    const full = resolvePath(input.file_path, ctx, opts.cwd);
    try {
      const dir = dirname(full);
      await mkdir(dir, { recursive: true });
      await writeFile(full, input.content, "utf8");
      const bytes = input.content.length;
      return `Wrote ${bytes} byte(s) to "${full}".`;
    } catch (e) {
      return `Error: could not write "${full}": ${errMessage(e)}. Check that the path is valid and you have write permission.`;
    }
  });
}

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

interface EditInput {
  file_path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count++;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

function makeEditTool(opts: NodeToolsOptions): Tool<EditInput> {
  return defineTool({
    name: "Edit",
    description:
      "Replace an exact substring in a file. By default `old_string` must " +
      "appear exactly once; pass `replace_all: true` to replace every " +
      "occurrence. Include enough surrounding context to make `old_string` " +
      "unique.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description: "Path to the file. Absolute, or relative to the working directory.",
        },
        old_string: {
          type: "string",
          description: "Exact text to find (must match the file byte-for-byte).",
        },
        new_string: {
          type: "string",
          description: "Replacement text.",
        },
        replace_all: {
          type: "boolean",
          description: "Replace all occurrences instead of requiring exactly one. Default false.",
        },
      },
      required: ["file_path", "old_string", "new_string"],
    },
  }).implement<EditInput>(async (input, ctx) => {
    if (!input || typeof input.file_path !== "string" || input.file_path.length === 0) {
      return "Error: `file_path` is required and must be a non-empty string.";
    }
    if (typeof input.old_string !== "string" || input.old_string.length === 0) {
      return "Error: `old_string` is required and must be a non-empty string.";
    }
    if (typeof input.new_string !== "string") {
      return "Error: `new_string` is required and must be a string.";
    }
    if (input.old_string === input.new_string) {
      return "Error: `old_string` and `new_string` are identical; nothing to change.";
    }

    const full = resolvePath(input.file_path, ctx, opts.cwd);
    let content: string;
    try {
      content = await readFile(full, "utf8");
    } catch (e) {
      if (await pathExists(full)) {
        return `Error: could not read "${full}" for editing: ${errMessage(e)}.`;
      }
      return `Error: file not found: "${full}". Use Write to create a new file, or fix the path.`;
    }

    const occurrences = countOccurrences(content, input.old_string);
    if (occurrences === 0) {
      return `Error: \`old_string\` not found in "${full}". The text must match exactly (including whitespace and indentation). Read the file to copy the exact text.`;
    }
    if (occurrences > 1 && !input.replace_all) {
      return `Error: \`old_string\` appears ${occurrences} times in "${full}". Either add more surrounding context to make it unique, or pass \`replace_all: true\` to replace every occurrence.`;
    }

    const updated = input.replace_all
      ? content.split(input.old_string).join(input.new_string)
      : content.replace(input.old_string, input.new_string);

    try {
      await writeFile(full, updated, "utf8");
    } catch (e) {
      return `Error: could not write changes to "${full}": ${errMessage(e)}.`;
    }
    const n = input.replace_all ? occurrences : 1;
    return `Replaced ${n} occurrence(s) in "${full}".`;
  });
}

// ---------------------------------------------------------------------------
// Bash
// ---------------------------------------------------------------------------

interface BashInput {
  command: string;
  timeout?: number;
}

const DEFAULT_BASH_TIMEOUT_MS = 120_000;

function decodeChunk(chunk: unknown): string {
  if (typeof chunk === "string") return chunk;
  // Bun/Node pass Buffer/Uint8Array; both have toString. Fall back to String().
  if (chunk && typeof (chunk as { toString?: () => string }).toString === "function") {
    return (chunk as { toString(enc?: string): string }).toString("utf8");
  }
  return String(chunk);
}

function makeBashTool(opts: NodeToolsOptions): Tool<BashInput> {
  return defineTool({
    name: "Bash",
    description:
      "Run a shell command and return its combined stdout + stderr. Supports a " +
      "millisecond `timeout` (default 120000). The command runs in the working " +
      "directory.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to execute." },
        timeout: {
          type: "number",
          description: "Timeout in milliseconds (optional, default 120000).",
        },
      },
      required: ["command"],
    },
  }).implement<BashInput>((input, ctx) => {
    if (!input || typeof input.command !== "string" || input.command.length === 0) {
      return "Error: `command` is required and must be a non-empty string.";
    }
    let timeoutMs = DEFAULT_BASH_TIMEOUT_MS;
    if (input.timeout !== undefined) {
      if (!Number.isFinite(input.timeout) || input.timeout <= 0) {
        return Promise.resolve("Error: `timeout` must be a positive number of milliseconds.");
      }
      timeoutMs = input.timeout;
    }

    const cwd = baseDir(ctx, opts.cwd);
    const command = input.command;
    const signal = ctx.signal;

    return new Promise<string>((resolvePromise) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(command, [], { cwd, shell: true });
      } catch (e) {
        resolvePromise(`Error: failed to start command: ${errMessage(e)}.`);
        return;
      }

      let out = "";
      let err = "";
      let settled = false;
      let timedOut = false;

      const finish = (result: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise(result);
      };

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // best effort
        }
      }, timeoutMs);

      const onAbort = () => {
        try {
          child.kill("SIGKILL");
        } catch {
          // best effort
        }
      };
      if (signal) {
        if (signal.aborted) onAbort();
        // Note: AbortSignal.addEventListener exists at runtime; the minimal
        // ambient type doesn't model it, so guard via duck-typing.
        const s = signal as unknown as {
          addEventListener?: (ev: string, cb: () => void) => void;
        };
        s.addEventListener?.("abort", onAbort);
      }

      child.stdout?.on("data", (c) => {
        out += decodeChunk(c);
      });
      child.stderr?.on("data", (c) => {
        err += decodeChunk(c);
      });
      child.on("error", (e) => {
        finish(`Error: command failed to run: ${errMessage(e)}.`);
      });
      child.on("close", (code) => {
        const combined = [out, err].filter((s) => s.length > 0).join(out && err ? "\n" : "");
        if (timedOut) {
          finish(
            truncate(
              `Error: command timed out after ${timeoutMs}ms and was killed.` +
                (combined ? `\nPartial output:\n${combined}` : ""),
              "Bash output",
            ),
          );
          return;
        }
        const header = code === 0 || code === null ? "" : `(exit code ${code})\n`;
        const body = combined.length > 0 ? combined : "(no output)";
        finish(truncate(header + body, "Bash output"));
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Glob
// ---------------------------------------------------------------------------

interface GlobInput {
  pattern: string;
  path?: string;
}

/** Pure-JS recursive glob fallback when `Bun.Glob` is unavailable (plain Node). */
async function jsGlob(pattern: string, root: string): Promise<string[]> {
  const regex = globToRegExp(pattern);
  const results: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
      } else if (entry.isFile()) {
        const rel = relative(root, abs);
        if (regex.test(rel)) results.push(rel);
      }
    }
  }

  await walk(root);
  return results;
}

/** Translate a glob pattern into a RegExp matching relative POSIX-ish paths. */
function globToRegExp(pattern: string): RegExp {
  // Normalize backslashes so windows-style separators in patterns still work.
  const p = pattern.replace(/\\/g, "/");
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*") {
      if (p[i + 1] === "*") {
        // "**" matches across directory separators.
        re += ".*";
        i++;
        if (p[i + 1] === "/") i++; // consume the slash after **
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(c as string)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

function makeGlobTool(opts: NodeToolsOptions): Tool<GlobInput> {
  return defineTool({
    name: "Glob",
    description:
      "Find files matching a glob pattern (e.g. `**/*.ts`, `src/*.json`). " +
      "Returns relative paths. Uses Bun's native globber when available, " +
      "otherwise a built-in recursive scan (skips node_modules and .git).",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern, e.g. `**/*.ts`." },
        path: {
          type: "string",
          description: "Directory to search in (optional; defaults to the working directory).",
        },
      },
      required: ["pattern"],
    },
  }).implement<GlobInput>(async (input, ctx) => {
    if (!input || typeof input.pattern !== "string" || input.pattern.length === 0) {
      return "Error: `pattern` is required and must be a non-empty string.";
    }
    const root = input.path ? resolvePath(input.path, ctx, opts.cwd) : baseDir(ctx, opts.cwd);
    if (!(await pathExists(root))) {
      return `Error: search path not found: "${root}".`;
    }

    let matches: string[];
    try {
      if (typeof Bun !== "undefined" && Bun?.Glob) {
        const glob = new Bun.Glob(input.pattern);
        matches = [];
        for await (const m of glob.scan({ cwd: root, onlyFiles: true, dot: false })) {
          matches.push(m);
        }
      } else {
        matches = await jsGlob(input.pattern, root);
      }
    } catch (e) {
      return `Error: glob failed for pattern "${input.pattern}": ${errMessage(e)}.`;
    }

    if (matches.length === 0) {
      return `No files matched "${input.pattern}" under "${root}".`;
    }
    matches.sort();
    return truncate(matches.join("\n"), "Glob output");
  });
}

// ---------------------------------------------------------------------------
// Grep
// ---------------------------------------------------------------------------

interface GrepInput {
  pattern: string;
  path?: string;
  glob?: string;
  ignore_case?: boolean;
}

function makeGrepTool(opts: NodeToolsOptions): Tool<GrepInput> {
  return defineTool({
    name: "Grep",
    description:
      "Search file contents for a regular expression. Prefers the system " +
      "`ripgrep` (rg) binary for speed; falls back to a built-in JS scan. " +
      "Returns matching lines as `path:line:text`.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to search for." },
        path: {
          type: "string",
          description: "File or directory to search (optional; defaults to the working directory).",
        },
        glob: {
          type: "string",
          description: "Only search files matching this glob (optional, e.g. `*.ts`).",
        },
        ignore_case: {
          type: "boolean",
          description: "Case-insensitive search. Default false.",
        },
      },
      required: ["pattern"],
    },
  }).implement<GrepInput>(async (input, ctx) => {
    if (!input || typeof input.pattern !== "string" || input.pattern.length === 0) {
      return "Error: `pattern` is required and must be a non-empty string.";
    }
    const searchPath = input.path
      ? resolvePath(input.path, ctx, opts.cwd)
      : baseDir(ctx, opts.cwd);
    if (!(await pathExists(searchPath))) {
      return `Error: search path not found: "${searchPath}".`;
    }

    const rgPath = whichRipgrep();
    if (rgPath) {
      const viaRg = await grepWithRipgrep(rgPath, input, searchPath, ctx);
      if (viaRg !== null) return viaRg;
      // fall through to JS scan on rg failure
    }
    return grepWithJs(input, searchPath, opts);
  });
}

/** Locate ripgrep on PATH, preferring Bun.which but tolerating its absence. */
function whichRipgrep(): string | null {
  try {
    if (typeof Bun !== "undefined" && typeof Bun?.which === "function") {
      return Bun.which("rg");
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Run ripgrep. Returns the formatted string, or `null` if rg could not be used
 * (so the caller can fall back to the JS scanner).
 */
function grepWithRipgrep(
  rgPath: string,
  input: GrepInput,
  searchPath: string,
  ctx: ToolContext,
): Promise<string | null> {
  const args = ["--no-heading", "--line-number", "--color", "never"];
  if (input.ignore_case) args.push("--ignore-case");
  if (input.glob) args.push("--glob", input.glob);
  args.push("--regexp", input.pattern, searchPath);

  return new Promise<string | null>((resolvePromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(rgPath, args, { cwd: searchPath, shell: false });
    } catch {
      resolvePromise(null);
      return;
    }
    let out = "";
    let err = "";
    let settled = false;
    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // best effort
      }
    };
    if (ctx.signal) {
      const s = ctx.signal as unknown as {
        aborted: boolean;
        addEventListener?: (ev: string, cb: () => void) => void;
      };
      if (s.aborted) onAbort();
      s.addEventListener?.("abort", onAbort);
    }
    child.stdout?.on("data", (c) => {
      out += decodeChunk(c);
    });
    child.stderr?.on("data", (c) => {
      err += decodeChunk(c);
    });
    child.on("error", () => {
      if (settled) return;
      settled = true;
      resolvePromise(null);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      // rg exit codes: 0 = matches, 1 = no matches, 2 = error.
      if (code === 2) {
        resolvePromise(null);
        return;
      }
      if (out.length === 0) {
        resolvePromise(`No matches for "${input.pattern}".`);
        return;
      }
      // Make ripgrep paths relative for stable, compact output.
      const normalized = out
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => makeRgLineRelative(l, searchPath))
        .join("\n");
      resolvePromise(truncate(normalized, "Grep output") + (err ? "" : ""));
    });
  });
}

/** Strip the search-root prefix from a ripgrep `path:line:text` line. */
function makeRgLineRelative(line: string, root: string): string {
  // ripgrep prints absolute paths when given an absolute searchPath.
  const idx = line.indexOf(":");
  if (idx === -1) return line;
  const filePart = line.slice(0, idx);
  const rest = line.slice(idx);
  try {
    const rel = relative(root, filePart);
    return (rel.length > 0 ? rel : filePart) + rest;
  } catch {
    return line;
  }
}

/** Pure-JS content search fallback. */
async function grepWithJs(
  input: GrepInput,
  searchPath: string,
  opts: NodeToolsOptions,
): Promise<string> {
  let regex: RegExp;
  try {
    regex = new RegExp(input.pattern, input.ignore_case ? "i" : "");
  } catch (e) {
    return `Error: invalid regular expression "${input.pattern}": ${errMessage(e)}.`;
  }

  const globRegex = input.glob ? globToRegExp(input.glob) : null;
  const results: string[] = [];

  let isDir: boolean;
  try {
    isDir = (await stat(searchPath)).isDirectory();
  } catch (e) {
    return `Error: could not stat "${searchPath}": ${errMessage(e)}.`;
  }

  const scanFile = async (absPath: string, displayPath: string): Promise<void> => {
    let text: string;
    try {
      text = await readFile(absPath, "utf8");
    } catch {
      return; // unreadable/binary — skip
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i] as string;
      if (regex.test(ln)) {
        results.push(`${displayPath}:${i + 1}:${ln}`);
        if (results.length >= 2000) return;
      }
    }
  };

  if (!isDir) {
    await scanFile(searchPath, searchPath);
  } else {
    const root = searchPath;
    const walk = async (dir: string): Promise<void> => {
      if (results.length >= 2000) return;
      let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(abs);
        } else if (entry.isFile()) {
          const rel = relative(root, abs);
          if (globRegex && !globRegex.test(rel)) continue;
          await scanFile(abs, rel);
        }
        if (results.length >= 2000) return;
      }
    };
    await walk(root);
  }

  // `opts` reserved for future config (e.g. ignore lists); referenced to satisfy lint.
  void opts;

  if (results.length === 0) {
    return `No matches for "${input.pattern}".`;
  }
  return truncate(results.join("\n"), "Grep output");
}

// ---------------------------------------------------------------------------
// Factory + aggregate export
// ---------------------------------------------------------------------------

/**
 * Build the Node/Bun tool set, optionally bound to a default working directory.
 * `ctx.cwd` (passed per-call by the agent) still takes precedence over `opts.cwd`.
 */
export function createNodeTools(opts: NodeToolsOptions = {}): Tool[] {
  return [
    makeReadTool(opts),
    makeWriteTool(opts),
    makeEditTool(opts),
    makeBashTool(opts),
    makeGlobTool(opts),
    makeGrepTool(opts),
  ];
}

/** The default Node/Bun tool set (no bound cwd; uses `ctx.cwd` / process cwd). */
export const nodeTools: Tool[] = createNodeTools();
