// @mca/tools-rn — iOS / React Native "reserved interface" tool adapters.
//
// This package is ZERO-dependency by design. It does NOT import any React
// Native library (no `expo-file-system`, no `react-native-fs`, no `react-native`
// itself). Instead it defines a small `FileSystemPort` interface and lets the
// host app inject a concrete implementation. That injection seam IS the
// "reserved interface": the agent core stays platform-agnostic and the mobile
// app supplies the real file access at the edge.
//
// Why no shell on iOS:
//   iOS apps are sandboxed and have no general-purpose shell. There is no
//   `/bin/sh`, no `child_process`, no arbitrary process spawning. So the Bash
//   tool here is intentionally a stub that returns a clear error directing the
//   model to use the concrete capability tools (Read/Write/Edit/Glob) instead.
//
// ---------------------------------------------------------------------------
// How to implement FileSystemPort with expo-file-system (host-app side)
// ---------------------------------------------------------------------------
//
// In your React Native / Expo app (NOT in this package — keep this package
// dependency-free), wire up a port like the following and pass it to
// `createRnTools`:
//
//   import * as FileSystem from "expo-file-system";
//   import { createRnTools, type FileSystemPort } from "@mca/tools-rn";
//
//   // Paths are resolved relative to the app's document directory so the model
//   // can use simple relative paths like "notes/todo.md".
//   const base = FileSystem.documentDirectory ?? "";
//   const toUri = (p: string) => base + p.replace(/^\/+/, "");
//
//   const expoFs: FileSystemPort = {
//     async readFile(path) {
//       return FileSystem.readAsStringAsync(toUri(path));
//     },
//     async writeFile(path, content) {
//       // Ensure the parent directory exists before writing.
//       const uri = toUri(path);
//       const dir = uri.slice(0, uri.lastIndexOf("/"));
//       await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(
//         () => {},
//       );
//       await FileSystem.writeAsStringAsync(uri, content);
//     },
//     async exists(path) {
//       const info = await FileSystem.getInfoAsync(toUri(path));
//       return info.exists;
//     },
//     async readDir(path) {
//       return FileSystem.readDirectoryAsync(toUri(path));
//     },
//   };
//
//   const tools = createRnTools(expoFs);
//   // ...pass `tools` to createAgent({ tools, ... }) from @mca/core.
//
// The same shape works with react-native-fs (RNFS.readFile / writeFile /
// exists / readdir) — only the body of each method changes.

import { defineTool } from "@mca/core";
import type { Tool } from "@mca/core";

// ---------------------------------------------------------------------------
// Reserved interface: the only thing the host app must implement.
// ---------------------------------------------------------------------------

/**
 * Minimal file-system contract the RN tools depend on. The host application
 * injects a concrete implementation (e.g. backed by `expo-file-system` or
 * `react-native-fs`). This is the "reserved interface" — `@mca/tools-rn` itself
 * pulls in no platform libraries.
 *
 * All methods are async. Paths are opaque strings interpreted by the port; the
 * tools never assume POSIX semantics beyond using "/" as a path separator for
 * the Glob helper.
 */
export interface FileSystemPort {
  /** Read a file's full text content. Reject if the file does not exist. */
  readFile(path: string): Promise<string>;
  /** Write (creating or overwriting) a file's full text content. */
  writeFile(path: string, content: string): Promise<void>;
  /** Whether a file or directory exists at `path`. */
  exists(path: string): Promise<boolean>;
  /** List the immediate entry names within a directory. */
  readDir(path: string): Promise<string[]>;
}

// ---------------------------------------------------------------------------
// Tool input shapes
// ---------------------------------------------------------------------------

interface ReadInput {
  path: string;
}

interface WriteInput {
  path: string;
  content: string;
}

interface EditInput {
  path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

interface GlobInput {
  pattern: string;
  path?: string;
}

interface BashInput {
  command: string;
}

// ---------------------------------------------------------------------------
// JSON Schemas (plain Anthropic input_schema shape)
// ---------------------------------------------------------------------------

const readSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "Path of the file to read (relative to the app sandbox).",
    },
  },
  required: ["path"],
  additionalProperties: false,
};

const writeSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "Path of the file to write. Created or overwritten.",
    },
    content: {
      type: "string",
      description: "Full text content to write to the file.",
    },
  },
  required: ["path", "content"],
  additionalProperties: false,
};

const editSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    path: { type: "string", description: "Path of the file to edit." },
    old_string: {
      type: "string",
      description: "Exact text to replace. Must be unique unless replace_all.",
    },
    new_string: {
      type: "string",
      description: "Replacement text.",
    },
    replace_all: {
      type: "boolean",
      description: "Replace every occurrence instead of requiring uniqueness.",
    },
  },
  required: ["path", "old_string", "new_string"],
  additionalProperties: false,
};

const globSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    pattern: {
      type: "string",
      description:
        "Glob pattern matched against file names, e.g. '*.ts' or 'src/*.md'. " +
        "Supports '*' (any chars except '/') and '**' (any chars including '/').",
    },
    path: {
      type: "string",
      description: "Directory to search. Defaults to '.' (the sandbox root).",
    },
  },
  required: ["pattern"],
  additionalProperties: false,
};

const bashSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    command: {
      type: "string",
      description: "Shell command to execute (NOT available on iOS).",
    },
  },
  required: ["command"],
  additionalProperties: false,
};

// ---------------------------------------------------------------------------
// Glob helpers (pure; no platform deps)
// ---------------------------------------------------------------------------

/**
 * Escape regex metacharacters in a literal string segment.
 */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Compile a simple glob pattern to a RegExp. Supports:
 *   - `**` → any characters including "/"
 *   - `*`  → any characters except "/"
 *   - `?`  → exactly one character except "/"
 * Everything else is matched literally.
 */
function globToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i++;
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += escapeRegex(ch as string);
    }
  }
  return new RegExp(`^${out}$`);
}

/**
 * Recursively collect file paths under `dir` (relative to it) using only the
 * injected port. Directories are detected heuristically: an entry whose
 * `readDir` succeeds is treated as a directory. Depth is bounded to avoid
 * runaway traversal of deep trees.
 */
async function walk(
  fs: FileSystemPort,
  dir: string,
  prefix: string,
  depth: number,
  acc: string[],
): Promise<void> {
  if (depth < 0) return;
  let entries: string[];
  try {
    entries = await fs.readDir(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const childPath = dir === "." || dir === "" ? name : `${dir}/${name}`;
    const rel = prefix ? `${prefix}/${name}` : name;
    let childEntries: string[] | null = null;
    try {
      childEntries = await fs.readDir(childPath);
    } catch {
      childEntries = null;
    }
    if (childEntries !== null) {
      // It's a directory: recurse.
      await walk(fs, childPath, rel, depth - 1, acc);
    } else {
      acc.push(rel);
    }
  }
}

// ---------------------------------------------------------------------------
// Tool factory
// ---------------------------------------------------------------------------

/**
 * Build the iOS / React Native tool set backed by an injected `FileSystemPort`.
 *
 * Returns Read, Write, Edit, Glob (all using `fs`) and Bash (a stub that always
 * returns an error explaining shell is unavailable on iOS). The returned tools
 * are plain `@mca/core` `Tool` objects suitable for `createAgent({ tools })`.
 */
export function createRnTools(fs: FileSystemPort): Tool[] {
  const read = defineTool({
    name: "Read",
    description:
      "Read the full text content of a file from the app sandbox via the " +
      "injected file-system port.",
    inputSchema: readSchema,
  }).implement<ReadInput>(async (input) => {
    if (!input?.path) return "Error: 'path' is required.";
    try {
      return await fs.readFile(input.path);
    } catch (err) {
      return `Error reading ${input.path}: ${errMessage(err)}`;
    }
  });

  const write = defineTool({
    name: "Write",
    description:
      "Write (create or overwrite) a file in the app sandbox via the injected " +
      "file-system port.",
    inputSchema: writeSchema,
  }).implement<WriteInput>(async (input) => {
    if (!input?.path) return "Error: 'path' is required.";
    try {
      await fs.writeFile(input.path, input.content ?? "");
      return `Wrote ${input.path} (${(input.content ?? "").length} chars).`;
    } catch (err) {
      return `Error writing ${input.path}: ${errMessage(err)}`;
    }
  });

  const edit = defineTool({
    name: "Edit",
    description:
      "Replace a string in a file. Requires the target file to exist and " +
      "(unless replace_all) the old_string to appear exactly once.",
    inputSchema: editSchema,
  }).implement<EditInput>(async (input) => {
    if (!input?.path) return "Error: 'path' is required.";
    if (input.old_string === input.new_string) {
      return "Error: old_string and new_string are identical.";
    }
    // Existence check via the injected port gives a clearer error than letting
    // readFile fail, and keeps FileSystemPort.exists part of the live contract.
    try {
      if (!(await fs.exists(input.path))) {
        return `Error: file ${input.path} does not exist.`;
      }
    } catch (err) {
      return `Error checking ${input.path}: ${errMessage(err)}`;
    }
    let content: string;
    try {
      content = await fs.readFile(input.path);
    } catch (err) {
      return `Error reading ${input.path}: ${errMessage(err)}`;
    }
    const occurrences = countOccurrences(content, input.old_string);
    if (occurrences === 0) {
      return `Error: old_string not found in ${input.path}.`;
    }
    if (occurrences > 1 && !input.replace_all) {
      return `Error: old_string is not unique in ${input.path} (${occurrences} matches); set replace_all or add more context.`;
    }
    const next = input.replace_all
      ? content.split(input.old_string).join(input.new_string)
      : content.replace(input.old_string, input.new_string);
    try {
      await fs.writeFile(input.path, next);
    } catch (err) {
      return `Error writing ${input.path}: ${errMessage(err)}`;
    }
    return `Edited ${input.path} (${occurrences} replacement${occurrences === 1 ? "" : "s"}).`;
  });

  const glob = defineTool({
    name: "Glob",
    description:
      "Find files whose path matches a glob pattern, searching recursively " +
      "from the given directory using the injected file-system port.",
    inputSchema: globSchema,
  }).implement<GlobInput>(async (input) => {
    if (!input?.pattern) return "Error: 'pattern' is required.";
    const root = input.path && input.path.length > 0 ? input.path : ".";
    const acc: string[] = [];
    await walk(fs, root, "", 24, acc);
    const re = globToRegExp(input.pattern);
    const matched = acc.filter((p) => re.test(p) || re.test(baseName(p)));
    if (matched.length === 0) return "No files matched.";
    matched.sort();
    return matched.join("\n");
  });

  const bash = defineTool({
    name: "Bash",
    description:
      "Execute a shell command. NOTE: not available on iOS — this tool always " +
      "returns an error. Use Read/Write/Edit/Glob instead.",
    inputSchema: bashSchema,
  }).implement<BashInput>(() => {
    return "Error: Bash 在 iOS 不可用,请用具体能力工具(Read/Write/Edit/Glob)。";
  });

  return [read, write, edit, glob, bash];
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") return 0;
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count++;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

function baseName(p: string): string {
  const i = p.lastIndexOf("/");
  return i === -1 ? p : p.slice(i + 1);
}
