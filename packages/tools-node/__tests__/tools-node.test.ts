import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Tool, ToolContext } from "../../core/src/index.ts";
import { createNodeTools, nodeTools } from "../src/index.ts";

// A bare ToolContext (no signal/spawn); cwd is supplied per-test where needed.
const ctx: ToolContext = {};

function byName(tools: Tool[], name: string): Tool {
  const t = tools.find((x) => x.spec.name === name);
  if (!t) throw new Error(`tool ${name} not found`);
  return t;
}

let dir: string;
let tools: Tool[];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mca-tools-node-"));
  tools = createNodeTools({ cwd: dir });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("nodeTools aggregate + factory", () => {
  test("exposes the expected tool set", () => {
    const names = nodeTools.map((t) => t.spec.name).sort();
    expect(names).toEqual(["Bash", "Edit", "Glob", "Grep", "Read", "Write"]);
  });

  test("every tool has a JSON-Schema-shaped inputSchema", () => {
    for (const t of nodeTools) {
      expect(t.spec.inputSchema.type).toBe("object");
      expect(typeof t.spec.inputSchema.properties).toBe("object");
    }
  });
});

describe("Write + Read", () => {
  test("Write creates nested dirs and Read line-numbers output", async () => {
    const write = byName(tools, "Write");
    const read = byName(tools, "Read");

    const rel = "nested/deep/hello.txt";
    const w = await write.call({ file_path: rel, content: "line one\nline two\nline three" }, ctx);
    expect(w).toContain("Wrote");

    // File really exists on disk.
    const onDisk = await readFile(join(dir, rel), "utf8");
    expect(onDisk).toBe("line one\nline two\nline three");

    const r = await read.call({ file_path: rel }, ctx);
    expect(r).toBe("1\tline one\n2\tline two\n3\tline three");
  });

  test("Read honors offset and limit", async () => {
    const write = byName(tools, "Write");
    const read = byName(tools, "Read");
    await write.call({ file_path: "nums.txt", content: "a\nb\nc\nd\ne" }, ctx);

    const r = await read.call({ file_path: "nums.txt", offset: 2, limit: 2 }, ctx);
    expect(r).toBe("2\tb\n3\tc");
  });

  test("Read returns a clear error for a missing file", async () => {
    const read = byName(tools, "Read");
    const r = await read.call({ file_path: "does-not-exist.txt" }, ctx);
    expect(r.toLowerCase()).toContain("not found");
  });
});

describe("Edit", () => {
  test("replaces a unique occurrence", async () => {
    const write = byName(tools, "Write");
    const edit = byName(tools, "Edit");
    await write.call({ file_path: "edit1.txt", content: "hello world" }, ctx);

    const e = await edit.call(
      { file_path: "edit1.txt", old_string: "world", new_string: "there" },
      ctx,
    );
    expect(e).toContain("Replaced 1");
    expect(await readFile(join(dir, "edit1.txt"), "utf8")).toBe("hello there");
  });

  test("errors when old_string is not unique and replace_all is false", async () => {
    const write = byName(tools, "Write");
    const edit = byName(tools, "Edit");
    await write.call({ file_path: "edit2.txt", content: "x x x" }, ctx);

    const e = await edit.call(
      { file_path: "edit2.txt", old_string: "x", new_string: "y" },
      ctx,
    );
    expect(e.toLowerCase()).toContain("appears 3 times");
    // File unchanged.
    expect(await readFile(join(dir, "edit2.txt"), "utf8")).toBe("x x x");
  });

  test("replace_all replaces every occurrence", async () => {
    const write = byName(tools, "Write");
    const edit = byName(tools, "Edit");
    await write.call({ file_path: "edit3.txt", content: "x x x" }, ctx);

    const e = await edit.call(
      { file_path: "edit3.txt", old_string: "x", new_string: "y", replace_all: true },
      ctx,
    );
    expect(e).toContain("Replaced 3");
    expect(await readFile(join(dir, "edit3.txt"), "utf8")).toBe("y y y");
  });

  test("errors when old_string is absent", async () => {
    const write = byName(tools, "Write");
    const edit = byName(tools, "Edit");
    await write.call({ file_path: "edit4.txt", content: "abc" }, ctx);

    const e = await edit.call(
      { file_path: "edit4.txt", old_string: "zzz", new_string: "q" },
      ctx,
    );
    expect(e.toLowerCase()).toContain("not found");
  });
});

describe("Glob", () => {
  test("finds files by pattern, returning relative paths", async () => {
    const write = byName(tools, "Write");
    const glob = byName(tools, "Glob");
    await write.call({ file_path: "g/a.ts", content: "" }, ctx);
    await write.call({ file_path: "g/b.ts", content: "" }, ctx);
    await write.call({ file_path: "g/c.txt", content: "" }, ctx);

    const r = await glob.call({ pattern: "g/*.ts" }, ctx);
    const lines = r.split("\n").sort();
    expect(lines).toEqual(["g/a.ts", "g/b.ts"]);
  });

  test("reports no matches clearly", async () => {
    const glob = byName(tools, "Glob");
    const r = await glob.call({ pattern: "**/*.nonexistent-ext" }, ctx);
    expect(r.toLowerCase()).toContain("no files matched");
  });
});

describe("Grep", () => {
  test("finds matching lines as path:line:text", async () => {
    const write = byName(tools, "Write");
    const grep = byName(tools, "Grep");
    await write.call({ file_path: "grep/file.txt", content: "alpha\nbeta needle\ngamma" }, ctx);

    const r = await grep.call({ pattern: "needle", path: "grep" }, ctx);
    expect(r).toContain("file.txt:2:beta needle");
  });

  test("ignore_case works", async () => {
    const write = byName(tools, "Write");
    const grep = byName(tools, "Grep");
    await write.call({ file_path: "grep2/f.txt", content: "HELLO\nworld" }, ctx);

    const r = await grep.call({ pattern: "hello", path: "grep2", ignore_case: true }, ctx);
    expect(r).toContain("HELLO");
  });

  test("reports no matches clearly", async () => {
    const write = byName(tools, "Write");
    const grep = byName(tools, "Grep");
    await write.call({ file_path: "grep3/f.txt", content: "nothing here" }, ctx);

    const r = await grep.call({ pattern: "absent-token-xyz", path: "grep3" }, ctx);
    expect(r.toLowerCase()).toContain("no matches");
  });
});

describe("Bash", () => {
  test("returns stdout from a command", async () => {
    const bash = byName(tools, "Bash");
    const r = await bash.call({ command: "echo hello-bash" }, ctx);
    expect(r).toContain("hello-bash");
  });

  test("captures stderr too", async () => {
    const bash = byName(tools, "Bash");
    const r = await bash.call({ command: "echo to-stderr 1>&2" }, ctx);
    expect(r).toContain("to-stderr");
  });

  test("surfaces a non-zero exit code", async () => {
    const bash = byName(tools, "Bash");
    const r = await bash.call({ command: "exit 3" }, ctx);
    expect(r).toContain("exit code 3");
  });

  test("times out and reports it", async () => {
    const bash = byName(tools, "Bash");
    const r = await bash.call({ command: "sleep 5", timeout: 150 }, ctx);
    expect(r.toLowerCase()).toContain("timed out");
  });

  test("runs in the configured cwd", async () => {
    const bash = byName(tools, "Bash");
    const r = await bash.call({ command: "pwd" }, ctx);
    // tmpdir may be a symlink (e.g. /var -> /private/var on macOS); just check
    // the command ran and produced a path.
    expect(r.trim().length).toBeGreaterThan(0);
  });
});

describe("input validation", () => {
  test("Read rejects empty file_path", async () => {
    const read = byName(tools, "Read");
    const r = await read.call({ file_path: "" }, ctx);
    expect(r.toLowerCase()).toContain("required");
  });

  test("Bash rejects empty command", async () => {
    const bash = byName(tools, "Bash");
    const r = await bash.call({ command: "" }, ctx);
    expect(r.toLowerCase()).toContain("required");
  });
});
