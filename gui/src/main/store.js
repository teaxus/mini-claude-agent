import { app } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'

// 极简 JSON 存储：config.json（配置 + LLM 供应商）、chats.json（会话，按 id 存）。
// 都落在 app.getPath('userData') 下。

function readJson(file, fallback) {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : fallback
  } catch {
    return fallback
  }
}

function writeJson(file, data) {
  try {
    writeFileSync(file, JSON.stringify(data, null, 2))
  } catch (e) {
    console.error('[mca] 写文件失败', file, e && e.message)
  }
}

// ---- config.json ----
const configFile = () => join(app.getPath('userData'), 'config.json')
let configCache = null
function loadConfig() {
  if (!configCache) configCache = readJson(configFile(), {})
  return configCache
}
function saveConfig() {
  writeJson(configFile(), loadConfig())
}

export const configStore = {
  getAll() {
    return loadConfig()
  },
  get(key) {
    return loadConfig()[key]
  },
  set(key, value) {
    const c = loadConfig()
    c[key] = value
    saveConfig()
    return c[key]
  },

  // ---- LLM 供应商 / 模型 ----
  // providers: [{ id, name, provider, baseUrl, apiKey, currency, models:[{id, model, priceIn, priceOut}] }]
  getLlm() {
    const c = loadConfig()
    return {
      providers: c.providers || [],
      activeProviderId: c.activeProviderId || null,
      activeModelId: c.activeModelId || null
    }
  },
  saveLlm(providers, activeProviderId, activeModelId) {
    const c = loadConfig()
    c.providers = Array.isArray(providers) ? providers : []
    if (activeProviderId !== undefined) c.activeProviderId = activeProviderId
    if (activeModelId !== undefined) c.activeModelId = activeModelId
    // 收敛：当前选择必须落在现存供应商/模型上，否则回退到第一个。
    let p = c.providers.find((x) => x.id === c.activeProviderId)
    if (!p) {
      p = c.providers[0] || null
      c.activeProviderId = p ? p.id : null
    }
    if (p && !(p.models || []).find((x) => x.id === c.activeModelId)) {
      c.activeModelId = p.models && p.models[0] ? p.models[0].id : null
    }
    if (!p) c.activeModelId = null
    saveConfig()
    return this.getLlm()
  },
  setActiveLlm(providerId, modelId) {
    const c = loadConfig()
    if (providerId !== undefined) c.activeProviderId = providerId
    if (modelId !== undefined) c.activeModelId = modelId
    saveConfig()
    return this.getLlm()
  },
  // 解析「当前供应商 + 当前模型」为扁平结构，供 agent 桥接使用。
  getActiveLlm() {
    const { providers, activeProviderId, activeModelId } = this.getLlm()
    const prov = providers.find((x) => x.id === activeProviderId) || providers[0]
    if (!prov) return null
    const models = prov.models || []
    const model = models.find((x) => x.id === activeModelId) || models[0]
    if (!model) return null
    return { prov, model }
  },
  isLlmConfigured() {
    const a = this.getActiveLlm()
    return Boolean(a && a.prov && a.prov.apiKey && a.model && a.model.model)
  }
}

// ---- chats.json（对象：{ [id]: conv }）----
const chatsFile = () => join(app.getPath('userData'), 'chats.json')
let chatsCache = null
function loadChats() {
  if (!chatsCache) chatsCache = readJson(chatsFile(), {})
  return chatsCache
}
function saveChats() {
  writeJson(chatsFile(), loadChats())
}

export const chatStore = {
  list(mode, project) {
    const all = loadChats()
    return Object.values(all)
      .filter((x) => (!mode || x.mode === mode) && (!project || x.project === project))
      .map(({ id, title, mode, project, at }) => ({ id, title, mode, project, at }))
      .sort((a, b) => (b.at || 0) - (a.at || 0))
  },
  get(id) {
    return loadChats()[id] || null
  },
  save(conv) {
    const all = loadChats()
    const c = { ...conv, at: Date.now() }
    all[conv.id] = c
    saveChats()
    return c
  },
  remove(id) {
    const all = loadChats()
    delete all[id]
    saveChats()
    return true
  }
}
