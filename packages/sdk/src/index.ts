// mcagent — full SDK entry (Node / Bun hosts: servers, desktops, Raspberry Pi).
//
// Re-exports the whole @mca/* surface into one package. The @mca/* sources are
// bundled IN at build time (tsup `noExternal`), so a consumer installs only
// `mcagent` — no @mca/* packages, no workspace, no hardcoded paths.
//
// For browser / React Native hosts use the `mcagent/browser` entry instead
// (it excludes @mca/tools-node, which depends on node:* builtins).

export * from "@mca/core";
export * from "@mca/model-anthropic";
export * from "@mca/model-openai";
export * from "@mca/prompts";
export * from "@mca/tools-node";
