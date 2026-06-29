// mcagent/browser — entry for non-Node hosts (browser, React Native).
//
// Same core + model adapters + prompts as the main entry, but WITHOUT
// @mca/tools-node (which imports node:fs / node:child_process / node:path).
// Includes @mca/tools-rn — its tools take an injected FileSystemPort, so the
// package itself stays zero-dependency and platform-agnostic.
//
// Browser hosts: import { createAgent, createOpenAICompatModel } and inject
// your own tools via defineTool (or none). RN hosts: also use createRnTools.
// Remember to route model calls through a backend proxy (proxyUrl) so the API
// key never ships to the client.

export * from "@mca/core";
export * from "@mca/model-anthropic";
export * from "@mca/model-openai";
export * from "@mca/prompts";
export * from "@mca/tools-rn";
