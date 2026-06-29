// @mca/tools-node — Node/Bun-backed implementations of the @mca/core tool
// contracts (Read / Write / Edit / Bash / Glob / Grep). Out-of-the-box tools
// for servers, desktops, and Raspberry Pi.
//
// Usage:
//   import { nodeTools, createNodeTools } from "@mca/tools-node";
//   const tools = nodeTools;                      // default set
//   const scoped = createNodeTools({ cwd: "/srv/app" }); // bound working dir

export { createNodeTools, nodeTools } from "./tools.ts";
export type { NodeToolsOptions } from "./tools.ts";
