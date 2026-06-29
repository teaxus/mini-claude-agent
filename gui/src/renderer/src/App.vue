<template>
  <div class="app">
    <!-- 顶栏：标题 + 右上「设置」 -->
    <header class="app__bar">
      <div class="app__brand">
        <el-icon class="app__logo"><ChatLineRound /></el-icon>
        <span class="app__title">mini-claude-agent</span>
      </div>
      <button class="app__settings" title="设置 LLM" @click="openLlmSetup()">
        <el-icon><Setting /></el-icon>
        <span>设置</span>
      </button>
    </header>

    <!-- 主体：聊天 -->
    <main class="app__body">
      <ChatPanel />
    </main>

    <!-- LLM 配置弹窗（由顶栏「设置」或 ChatPanel 内「配置 LLM…」唤起） -->
    <LlmSetupDialog v-model="llmSetup" />
  </div>
</template>

<script setup>
import { ref, provide, onMounted } from 'vue'
import { useConfigStore } from './stores/config'
import ChatPanel from './components/ChatPanel.vue'
import LlmSetupDialog from './components/LlmSetupDialog.vue'

const cfg = useConfigStore()
const llmSetup = ref(false)

// 让 ChatPanel 里 inject('openLlmSetup') 能打开本设置弹窗。
function openLlmSetup() {
  llmSetup.value = true
}
provide('openLlmSetup', openLlmSetup)

onMounted(() => {
  cfg.load()
})
</script>

<style scoped lang="less">
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--wv-bg);
}
.app__bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 46px;
  padding: 0 16px;
  border-bottom: 1px solid var(--wv-border-soft);
  background: var(--wv-bg-deep);
}
.app__brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.app__logo {
  font-size: 18px;
  color: var(--wv-accent);
}
.app__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--wv-text-strong);
  letter-spacing: 0.2px;
}
.app__settings {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--wv-font);
  font-size: 12px;
  padding: 6px 12px;
  border-radius: var(--wv-radius-sm);
  border: 1px solid var(--wv-border);
  background: var(--wv-bg-deeper);
  color: var(--wv-text-muted);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
  .el-icon {
    font-size: 14px;
  }
  &:hover {
    color: var(--wv-cyan-text);
    border-color: var(--wv-accent-border);
  }
}
.app__body {
  flex: 1;
  min-height: 0;
}
</style>
