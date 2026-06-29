import { describe, expect, test } from "bun:test";
import type { ToolContext } from "../../core/src/index.ts";
import { createRnTools, type FileSystemPort } from "../src/index.ts";

const ctx: ToolContext = {};

/**
 * An in-memory FileSystemPort for testing — no platform deps. Directories are
 * inferred from the set of file paths: `readDir` succeeds for any path that is a
 * prefix (segment-wise) of a stored file, and lists the immediate children.
 */
function makeMemoryFs(initial: Record<string, string>): FileSystemPort {
  const files = new Map<string, string>(Object.entries(initial));

  const norm = (p: string) => p.replace(/^\.\/?/, "").replace(/^\/+/, "").replace(/\/+$/, "");

  return {
    async readFile(path) {
      const key = norm(path);
      if (!files.has(key)) throw new Error(`ENOENT: ${key}`);
      return files.get(key) as string;
    },
    async writeFile(path, content) {
      files.set(norm(path), content);
    },
    async exists(path) {
      const key = norm(path);
      if (files.has(key)) return true;
      const prefix = key === "" ? "" : `${key}/`;
      for (const f of files.keys()) if (f.startsWith(prefix)) return true;
      return false;
    },
    async readDir(path) {
      const dir = norm(path);
      const prefix = dir === "" ? "" : `${dir}/`;
      const children = new Set<string>();
      let isDir = dir === "";
      for (const f of files.keys()) {
        if (dir === "" ? true : f.startsWith(prefix)) {
          isDir = true;
          const rest = f.slice(prefix.length);
          if (rest.length === 0) continue;
          const seg = rest.split("/")[0] as string;
          children.add(seg);
        }
      }
      // A leaf file is NOT a directory.
      if (files.has(dir)) throw new Error(`ENOTDIR: ${dir}`);
      if (!isDir) throw new Error(`ENOENT: ${dir}`);
      return [...children];
    },
  };
}

function getTool(name: string) {
  const fs = makeMemoryFs({});
  const t = createRnTools(fs).find((x) => x.spec.name === name);
  if (!t) throw new Error(`tool ${name} missing`);
  return t;
}

describe("createRnTools", () => {
  test("exposes Read, Write, Edit, Glob, Bash", () => {
    const fs = makeMemoryFs({});
    const names = createRnTools(fs).map((t) => t.spec.name);
    expect(names).toEqual(["Read", "Write", "Edit", "Glob", "Bash"]);
  });

  test("every tool has a plain JSON-Schema inputSchema", () => {
    const fs = makeMemoryFs({});
    for (const t of createRnTools(fs)) {
      expect(t.spec.inputSchema).toMatchObject({ type: "object" });
      expect(typeof t.spec.description).toBe("string");
    }
  });
});

describe("Read", () => {
  test("reads existing file content", async () => {
    const fs = makeMemoryFs({ "a.txt": "hello" });
    const read = createRnTools(fs).find((t) => t.spec.name === "Read")!;
    expect(await read.call({ path: "a.txt" }, ctx)).toBe("hello");
  });

  test("returns an error string for a missing file", async () => {
    const fs = makeMemoryFs({});
    const read = createRnTools(fs).find((t) => t.spec.name === "Read")!;
    const out = await read.call({ path: "nope.txt" }, ctx);
    expect(out).toContain("Error reading nope.txt");
  });
});

describe("Write", () => {
  test("writes content readable via the port", async () => {
    const fs = makeMemoryFs({});
    const tools = createRnTools(fs);
    const write = tools.find((t) => t.spec.name === "Write")!;
    const read = tools.find((t) => t.spec.name === "Read")!;
    const out = await write.call({ path: "dir/new.md", content: "x" }, ctx);
    expect(out).toContain("Wrote dir/new.md");
    expect(await read.call({ path: "dir/new.md" }, ctx)).toBe("x");
  });
});

describe("Edit", () => {
  test("replaces a unique occurrence", async () => {
    const fs = makeMemoryFs({ "f.ts": "const x = 1;" });
    const tools = createRnTools(fs);
    const edit = tools.find((t) => t.spec.name === "Edit")!;
    const read = tools.find((t) => t.spec.name === "Read")!;
    const out = await edit.call(
      { path: "f.ts", old_string: "x = 1", new_string: "y = 2" },
      ctx,
    );
    expect(out).toContain("Edited f.ts");
    expect(await read.call({ path: "f.ts" }, ctx)).toBe("const y = 2;");
  });

  test("errors when old_string is not unique without replace_all", async () => {
    const fs = makeMemoryFs({ "f.ts": "a a a" });
    const edit = createRnTools(fs).find((t) => t.spec.name === "Edit")!;
    const out = await edit.call({ path: "f.ts", old_string: "a", new_string: "b" }, ctx);
    expect(out).toContain("not unique");
  });

  test("replace_all rewrites every occurrence", async () => {
    const fs = makeMemoryFs({ "f.ts": "a a a" });
    const tools = createRnTools(fs);
    const edit = tools.find((t) => t.spec.name === "Edit")!;
    const read = tools.find((t) => t.spec.name === "Read")!;
    await edit.call(
      { path: "f.ts", old_string: "a", new_string: "b", replace_all: true },
      ctx,
    );
    expect(await read.call({ path: "f.ts" }, ctx)).toBe("b b b");
  });

  test("errors when old_string is absent", async () => {
    const fs = makeMemoryFs({ "f.ts": "hello" });
    const edit = createRnTools(fs).find((t) => t.spec.name === "Edit")!;
    const out = await edit.call({ path: "f.ts", old_string: "zzz", new_string: "q" }, ctx);
    expect(out).toContain("not found");
  });
});

describe("Glob", () => {
  test("matches by basename pattern recursively", async () => {
    const fs = makeMemoryFs({
      "a.ts": "",
      "src/b.ts": "",
      "src/c.md": "",
      "src/deep/d.ts": "",
    });
    const glob = createRnTools(fs).find((t) => t.spec.name === "Glob")!;
    const out = await glob.call({ pattern: "*.ts" }, ctx);
    const lines = out.split("\n");
    expect(lines).toContain("a.ts");
    expect(lines).toContain("src/b.ts");
    expect(lines).toContain("src/deep/d.ts");
    expect(lines).not.toContain("src/c.md");
  });

  test("matches by full relative path pattern", async () => {
    const fs = makeMemoryFs({ "src/b.ts": "", "lib/b.ts": "" });
    const glob = createRnTools(fs).find((t) => t.spec.name === "Glob")!;
    const out = await glob.call({ pattern: "src/*.ts" }, ctx);
    expect(out).toBe("src/b.ts");
  });

  test("reports when nothing matches", async () => {
    const glob = getTool("Glob");
    const out = await glob.call({ pattern: "*.zzz" }, ctx);
    expect(out).toBe("No files matched.");
  });
});

describe("Bash", () => {
  test("always returns the iOS-unavailable error", async () => {
    const bash = getTool("Bash");
    const out = await bash.call({ command: "ls" }, ctx);
    expect(out).toContain("Bash 在 iOS 不可用");
  });
});
