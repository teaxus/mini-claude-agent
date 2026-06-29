import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

// @mca/* 指向 monorepo 各 package 的 TS 源码入口，直接由 Vite/esbuild 打包（无需先 build core）。
const PKG_ROOT = resolve(__dirname, '../packages')
const mcaAlias = {
  '@mca/core': resolve(PKG_ROOT, 'core/src/index.ts'),
  '@mca/model-anthropic': resolve(PKG_ROOT, 'model-anthropic/src/index.ts'),
  '@mca/model-openai': resolve(PKG_ROOT, 'model-openai/src/index.ts'),
  '@mca/prompts': resolve(PKG_ROOT, 'prompts/src/index.ts'),
  '@mca/tools-node': resolve(PKG_ROOT, 'tools-node/src/index.ts')
}

// externalizeDepsPlugin 会把 dependencies 标记为 external（不打包）。
// 但 @mca/* 是源码别名，必须打包进产物，所以从 external 中排除它们。
const mcaExclude = {
  exclude: ['@mca/core', '@mca/model-anthropic', '@mca/model-openai', '@mca/prompts', '@mca/tools-node']
}

export default defineConfig({
  main: {
    resolve: { alias: mcaAlias },
    plugins: [externalizeDepsPlugin(mcaExclude)],
    build: {
      outDir: 'out/main',
      // 显式指定入口：package.json 非 type:module 时 electron-vite 也能自动探测，
      // 但显式声明最稳，避免环境差异导致 “entry point is required”。
      rollupOptions: { input: resolve(__dirname, 'src/main/index.js') }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: resolve(__dirname, 'src/preload/index.js'),
        output: { format: 'cjs', entryFileNames: '[name].js' }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: { '@': resolve(__dirname, 'src/renderer/src'), ...mcaAlias }
    },
    build: {
      outDir: 'out/renderer',
      rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') }
    },
    plugins: [vue()]
  }
})
