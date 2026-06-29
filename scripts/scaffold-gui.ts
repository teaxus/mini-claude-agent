/**
 * scaffold-gui.ts — 把 mini-claude-agent 的 Electron GUI 作为「模版」拷到一个新项目，
 * 自动重写身份信息（app 名 / 标题 / 包名）并解决 `@mca/*` 依赖解析，产出一个
 * 自包含、可二次编辑的 agent 桌面应用脚手架。
 *
 * 为什么需要它：`gui/electron.vite.config.mjs` 用一个写死的别名把 `@mca/*` 指向
 * `../packages/<pkg>/src`。一旦把 `gui/` 拷出本仓库，`../packages` 就不存在了，
 * 应用构建即失败。本脚本默认把用到的 5 个 `@mca/*` 包一起「内联」到目标目录
 * （vendor 模式），并把别名重指过去，于是拷出去的副本开箱即用。
 *
 * 用法（在 mini-claude-agent/ 根目录用 Bun 运行）：
 *   bun run scripts/scaffold-gui.ts <目标目录> [选项]
 *   bun run scaffold:gui          <目标目录> [选项]   # 若已加 package.json 脚本
 *
 * 选项：
 *   --name "<显示名>"      窗口标题 / 包描述，缺省 "My Agent"
 *   --app-id <AppId>       Electron app 名（决定 userData 配置目录）+ 包名，缺省由 name 派生
 *   --mode vendor|sdk      vendor(默认)=内联 @mca/* 源码；sdk=依赖已发布的 npm 包 mcagent（无写死路径）
 *   --packages <path>      不内联，改为把 vite 别名 PKG_ROOT 指向该路径
 *                          （用于 git submodule / monorepo 相对路径等高级场景）
 *   --force                目标目录已存在且非空时也继续（覆盖同名文件）
 *
 * 示例：
 *   bun run scripts/scaffold-gui.ts ../my-agent-app --name "运维助手" --app-id OpsCopilot
 */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";

// ── 脚本自身定位：scripts/ 的上一级即仓库根；gui、packages 都在根下。 ──────────────
const REPO_ROOT = resolve(import.meta.dir, "..");
const GUI_SRC = join(REPO_ROOT, "gui");
const PACKAGES_SRC = join(REPO_ROOT, "packages");

// gui 用到的 @mca/* 包（与 electron.vite.config.mjs 的别名表一致；tools-rn 未被 GUI 使用）。
const VENDORED_PACKAGES = ["core", "model-anthropic", "model-openai", "prompts", "tools-node"];
const VENDOR_DIRNAME = "mca-packages"; // 目标目录内放置内联包的子目录名
// 每个内联包的 tsconfig.json 都 `extends: "../../tsconfig.base.json"`；内联后该相对路径
// 解析到目标项目根，故 vendor 模式需把仓库根的 base 配置一并拷到目标根（与 mca-packages/ 同级）。
const TSCONFIG_BASE = "tsconfig.base.json";
const MCAGENT_VERSION = "^0.1.0"; // sdk 模式下写入目标 package.json 的 mcagent 版本范围

// ── 拷贝时跳过的体积/产物/锁文件。 ─────────────────────────────────────────────
const GUI_SKIP = new Set(["node_modules", "out", ".git", "bun.lock", "package-lock.json", ".DS_Store"]);
const PKG_SKIP = new Set(["node_modules", "dist", ".git", ".DS_Store"]);

interface Options {
  target: string;
  name: string;
  appId: string;
  packagesPath?: string; // 给定则不 vendor，改把别名指向此路径（external 模式）
  sdk: boolean; // true = sdk 模式：依赖已发布的 mcagent 包，不内联、不别名
  force: boolean;
}

function parseArgs(argv: string[]): Options {
  const positionals: string[] = [];
  let name = "My Agent";
  let appId = "";
  let packagesPath: string | undefined;
  let sdk = false;
  let force = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--name") name = argv[++i] ?? name;
    else if (a === "--app-id") appId = argv[++i] ?? appId;
    else if (a === "--packages") packagesPath = argv[++i];
    else if (a === "--mode") {
      const m = argv[++i];
      if (m === "sdk") sdk = true;
      else if (m !== "vendor") fail("--mode 仅支持 vendor | sdk（external 路径请用 --packages）");
    } else if (a === "--force") force = true;
    else if (a.startsWith("--")) fail(`未知选项：${a}`);
    else positionals.push(a);
  }

  if (sdk && packagesPath) fail("--mode sdk 与 --packages 互斥（sdk 走 npm 依赖，不需要本地路径）");

  const target = positionals[0];
  if (!target) {
    fail(
      "缺少目标目录。\n用法：bun run scripts/scaffold-gui.ts <目标目录> [--name \"显示名\"] [--app-id AppId] [--mode vendor|sdk] [--packages <path>] [--force]",
    );
  }

  // app-id 缺省由 name 派生：只保留字母数字与 - _，确保可做目录名 / app 名。
  if (!appId) appId = sanitizeAppId(name) || "MyAgentGUI";
  else appId = sanitizeAppId(appId) || "MyAgentGUI";

  return { target: resolve(process.cwd(), target), name, appId, packagesPath, sdk, force };
}

function sanitizeAppId(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, "");
}

function fail(msg: string): never {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

/** 递归拷贝，按目录/文件名跳过 skip 集合中的项。 */
function copyTree(src: string, dest: string, skip: Set<string>): void {
  cpSync(src, dest, {
    recursive: true,
    filter: (from) => !skip.has(basename(from)),
  });
}

/** 读取 → 断言 old 存在 → 替换 → 写回。old 不存在则报警（说明模版已漂移）。 */
function rewrite(file: string, replacements: Array<[from: string, to: string]>): void {
  let text = readFileSync(file, "utf8");
  for (const [from, to] of replacements) {
    if (!text.includes(from)) {
      console.warn(`  ! 跳过：在 ${basename(file)} 未找到待替换片段（模版可能已变更）：${from.slice(0, 60)}`);
      continue;
    }
    text = text.split(from).join(to);
  }
  writeFileSync(file, text, "utf8");
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));

  if (!existsSync(GUI_SRC)) fail(`找不到 GUI 源：${GUI_SRC}（请在 mini-claude-agent 仓库内运行本脚本）`);

  if (existsSync(opts.target) && readdirSync(opts.target).length > 0 && !opts.force) {
    fail(`目标目录已存在且非空：${opts.target}\n如确认覆盖，请加 --force。`);
  }
  mkdirSync(opts.target, { recursive: true });

  console.log(`\n▶ 脚手架：${opts.name}  (app-id: ${opts.appId})`);
  console.log(`  源 GUI : ${GUI_SRC}`);
  console.log(`  目标   : ${opts.target}\n`);

  // 1) 拷贝 GUI 本体。
  console.log("• 拷贝 GUI 源码 …");
  copyTree(GUI_SRC, opts.target, GUI_SKIP);

  // 2) 解决 @mca/* 解析。
  const viteConfig = join(opts.target, "electron.vite.config.mjs");
  const ORIGINAL_PKG_ROOT = `const PKG_ROOT = resolve(__dirname, '../packages')`;
  if (opts.sdk) {
    // sdk 模式：依赖已发布的 mcagent 包。把 agent.js 的 @mca/* import 改成 mcagent，
    // 不内联、不改 vite 别名（别名键不再被任何 import 命中，是惰性死配置，可手动删）。
    console.log("• @mca/* 解析：sdk 模式 → 依赖 npm 包 mcagent（无内联、无写死路径）");
    rewrite(join(opts.target, "src/main/agent.js"), [
      ["from '@mca/core'", "from 'mcagent'"],
      ["from '@mca/model-anthropic'", "from 'mcagent'"],
      ["from '@mca/model-openai'", "from 'mcagent'"],
      ["from '@mca/tools-node'", "from 'mcagent'"],
      ["from '@mca/prompts'", "from 'mcagent'"],
    ]);
  } else if (opts.packagesPath) {
    // 高级模式：不 vendor，直接重指别名根。
    const p = opts.packagesPath.replace(/\\/g, "/");
    const expr = isAbsolute(p) ? `'${p}'` : `resolve(__dirname, '${p}')`;
    rewrite(viteConfig, [[ORIGINAL_PKG_ROOT, `const PKG_ROOT = ${expr}`]]);
    console.log(`• @mca/* 解析：指向外部 packages 路径 → ${opts.packagesPath}`);
  } else {
    // 默认 vendor 模式：把用到的包内联进目标目录，再把别名根指过去。
    console.log(`• 内联 @mca/* 包 → ${VENDOR_DIRNAME}/ …`);
    for (const pkg of VENDORED_PACKAGES) {
      const from = join(PACKAGES_SRC, pkg);
      if (!existsSync(from)) fail(`找不到要内联的包：${from}`);
      copyTree(from, join(opts.target, VENDOR_DIRNAME, pkg), PKG_SKIP);
      console.log(`    ✓ @mca/${pkg}`);
    }
    // 把仓库根的 tsconfig.base.json 一并拷到目标根：内联包 tsconfig 的
    // `extends: "../../tsconfig.base.json"` 解析到这里。缺它则 electron-vite/esbuild
    // 转译内联包源码时报 `failed to resolve "extends"`，bun run build 中断。
    const baseFrom = join(REPO_ROOT, TSCONFIG_BASE);
    if (!existsSync(baseFrom)) fail(`找不到 ${TSCONFIG_BASE}：${baseFrom}`);
    cpSync(baseFrom, join(opts.target, TSCONFIG_BASE));
    console.log(`    ✓ ${TSCONFIG_BASE}（供内联包 extends 解析）`);
    rewrite(viteConfig, [[ORIGINAL_PKG_ROOT, `const PKG_ROOT = resolve(__dirname, '${VENDOR_DIRNAME}')`]]);
  }

  // 3) 重写身份信息（4 处 seam）。
  console.log("• 重写身份信息 …");
  // 3a. package.json：name + description。
  const pkgJsonPath = join(opts.target, "package.json");
  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as Record<string, unknown>;
  pkgJson.name = opts.appId.toLowerCase();
  pkgJson.description = `${opts.name} — Electron agent GUI (基于 mini-claude-agent 模版)`;
  if (opts.sdk) {
    pkgJson.dependencies = {
      ...(pkgJson.dependencies as Record<string, string> | undefined),
      "mcagent": MCAGENT_VERSION,
    };
  }
  writeFileSync(pkgJsonPath, `${JSON.stringify(pkgJson, null, 2)}\n`, "utf8");

  // 3b. 主进程 app 名（决定 userData 配置目录）。
  rewrite(join(opts.target, "src/main/index.js"), [["app.setName('MCA-GUI')", `app.setName('${opts.appId}')`]]);

  // 3c. 窗口标题。
  rewrite(join(opts.target, "src/renderer/index.html"), [
    ["<title>Mini Claude Agent</title>", `<title>${opts.name}</title>`],
  ]);

  // 4) 落一份 SCAFFOLD-NEXT-STEPS.md，人/agent 都能照着继续。
  writeFileSync(join(opts.target, "SCAFFOLD-NEXT-STEPS.md"), nextStepsDoc(opts), "utf8");

  console.log("\n✓ 完成。下一步：\n");
  console.log(`  cd ${opts.target}`);
  console.log(
    opts.sdk
      ? "  bun install        # 安装 electron / vue / element-plus + mcagent（需 mcagent 已发布到 npm/私有源）"
      : "  bun install        # 安装 electron / vue / element-plus 等（@mca/* 已内联，无需安装）",
  );
  console.log("  bun run dev        # 启动开发模式");
  console.log("\n  二次编辑指引见目标目录下的 SCAFFOLD-NEXT-STEPS.md，");
  console.log("  以及本仓库 gui/二次开发模版指南.md。\n");
}

function nextStepsDoc(opts: Options): string {
  const mcaResolve = opts.sdk
    ? "npm 依赖 mcagent（无内联、无写死路径）"
    : opts.packagesPath
      ? `外部路径（vite 别名 PKG_ROOT 指向 ${opts.packagesPath}）`
      : `已内联到 ./${VENDOR_DIRNAME}/`;
  return `# ${opts.name} — 脚手架下一步

本项目由 mini-claude-agent 的 GUI 模版脚手架生成。

- app 名 / 配置目录：\`${opts.appId}\`（userData/${opts.appId}）
- \`@mca/*\` 解析：${mcaResolve}

## 运行

\`\`\`bash
bun install
bun run dev      # 开发
bun run build    # 打包
\`\`\`

## 二次编辑的关键文件（seam）

| 想改 | 文件 |
|---|---|
| agent 怎么组装（模型 / 工具 / 系统提示词 / A/B 子 agent） | \`src/main/agent.js\`（**主集成缝**） |
| 默认模型 / 供应商（也可运行时在 UI 里配） | UI「设置」对话框 \`src/renderer/src/components/LlmSetupDialog.vue\` + 存储 \`src/main/store.js\` |
| 品牌 / 文案 / 布局 | \`src/renderer/src/**\`（Vue3 + Element Plus） |
| 窗口标题 | \`src/renderer/index.html\` |
| app 名（配置目录） | \`src/main/index.js\` 的 \`app.setName\` |
| \`@mca/*\` 指向 | \`electron.vite.config.mjs\` 的 \`PKG_ROOT\` / \`mcaAlias\` |

## 把 agent 改成「统筹 + A/B 子 agent」

编辑 \`src/main/agent.js\`，把单个 \`createAgent(...)\` 换成带 \`subagents\` 的统筹 agent，
或自定义 dispatch 工具。详见 mini-claude-agent 的 \`mini-claude-code使用手册.md\` §7、§8。
`;
}

main();
