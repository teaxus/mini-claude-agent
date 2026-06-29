import { describe, expect, test } from "bun:test";
import { buildSystemPrompt, DEFAULT_SYSTEM_PROMPT } from "../src/index.ts";

describe("DEFAULT_SYSTEM_PROMPT", () => {
  test("is a non-empty string", () => {
    expect(typeof DEFAULT_SYSTEM_PROMPT).toBe("string");
    expect(DEFAULT_SYSTEM_PROMPT.length).toBeGreaterThan(0);
  });

  test("mentions the core tools and workflows", () => {
    for (const tool of ["Read", "Edit", "Write", "Bash", "Glob", "Grep", "TodoWrite", "Task"]) {
      expect(DEFAULT_SYSTEM_PROMPT).toContain(tool);
    }
  });
});

describe("buildSystemPrompt", () => {
  test("returns the default base when called with no args", () => {
    expect(buildSystemPrompt()).toBe(DEFAULT_SYSTEM_PROMPT);
  });

  test("uses a custom base", () => {
    expect(buildSystemPrompt({ base: "BASE" })).toBe("BASE");
  });

  test("appends context under a header", () => {
    const out = buildSystemPrompt({ base: "BASE", appendContext: "cwd: /tmp" });
    expect(out).toContain("BASE");
    expect(out).toContain("# Environment & context");
    expect(out).toContain("cwd: /tmp");
  });

  test("ignores empty / whitespace-only context", () => {
    expect(buildSystemPrompt({ base: "BASE", appendContext: "   " })).toBe("BASE");
  });
});
