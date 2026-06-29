// Minimal ambient declarations for the Node/Bun surface that @mca/tools-node
// references.
//
// This package is the *Node adapter*: it is allowed to use node builtins and
// Bun globals. But the monorepo's tsconfig.base uses `lib: ["ESNext"]` with no
// `@types/node` / `bun-types` (zero npm deps, offline install). Rather than pull
// in those large type packages, we declare here exactly the tiny slice of the
// runtime API we actually call. At runtime Bun/Node provide the real
// implementations.

// ---------------------------------------------------------------------------
// node:fs/promises
// ---------------------------------------------------------------------------
declare module "node:fs/promises" {
  export function readFile(path: string, encoding: "utf8"): Promise<string>;
  export function writeFile(path: string, data: string, encoding?: "utf8"): Promise<void>;
  export function mkdir(path: string, opts?: { recursive?: boolean }): Promise<string | undefined>;
  export function readdir(
    path: string,
    opts: { withFileTypes: true },
  ): Promise<Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>>;
  export function stat(
    path: string,
  ): Promise<{ isDirectory(): boolean; isFile(): boolean; size: number }>;
}

// ---------------------------------------------------------------------------
// node:path
// ---------------------------------------------------------------------------
declare module "node:path" {
  export function resolve(...segments: string[]): string;
  export function join(...segments: string[]): string;
  export function dirname(p: string): string;
  export function relative(from: string, to: string): string;
  export function isAbsolute(p: string): boolean;
  export const sep: string;
}

// ---------------------------------------------------------------------------
// node:child_process
// ---------------------------------------------------------------------------
declare module "node:child_process" {
  export interface SpawnOptions {
    cwd?: string;
    shell?: boolean | string;
    env?: Record<string, string | undefined>;
  }
  export interface ChildProcessLike {
    stdout: { on(event: "data", cb: (chunk: unknown) => void): void } | null;
    stderr: { on(event: "data", cb: (chunk: unknown) => void): void } | null;
    on(event: "error", cb: (err: Error) => void): void;
    on(event: "close", cb: (code: number | null) => void): void;
    kill(signal?: string): boolean;
  }
  export function spawn(
    command: string,
    args: string[],
    options: SpawnOptions,
  ): ChildProcessLike;
}

// ---------------------------------------------------------------------------
// Bun global (only the bits used here)
// ---------------------------------------------------------------------------
interface BunGlobal {
  /** Bun's fast directory globber. */
  Glob: new (pattern: string) => {
    scan(opts: { cwd?: string; onlyFiles?: boolean; dot?: boolean }): AsyncIterable<string>;
  };
  /** Bun's file abstraction (used for cheap existence checks). */
  file(path: string): { exists(): Promise<boolean> };
  /** Resolve a binary's absolute path on PATH (null if absent). */
  which(bin: string): string | null;
}

declare const Bun: BunGlobal | undefined;

// `process` — only the pieces we touch.
declare const process: {
  cwd(): string;
  platform: string;
  env: Record<string, string | undefined>;
};
