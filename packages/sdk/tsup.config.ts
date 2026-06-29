import { defineConfig } from "tsup";

// Build the `mcagent` publishable package.
//
// - Two entries: `.` (index, full/Node) and `./browser` (no node tools).
// - noExternal bundles the @mca/* workspace sources INTO the output, so the
//   published package is self-contained (consumer needs only `mcagent`).
// - node:* builtins stay external (provided by the Node runtime); the browser
//   entry simply never imports them.
// - Emits ESM (.js) + CJS (.cjs) + bundled type declarations (.d.ts).
export default defineConfig({
  entry: {
    index: "src/index.ts",
    browser: "src/browser.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  treeshake: true,
  sourcemap: true,
  platform: "node",
  target: "node18",
  noExternal: [/^@mca\//],
});
