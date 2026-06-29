import { app } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { readImageDataUrl, removeImages } from './chat-image-store.js'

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
  // providers: [{ id, name, provider, baseUrl, apiKey, currency, models:[{ id, model, priceIn, priceOut, vision, visionRef }] }]
  //   - vision: 该模型是否原生支持图片输入（由「测试」自动探测写入，可手动覆盖）
  //   - visionRef: { providerId, modelId } —— 无原生视觉时绑定的 VL 委托模型（聚合）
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
  // 额外解析视觉能力（聚合模型）：
  //   - nativeVision: 当前模型是否原生支持图片
  //   - visionDelegate: 无原生视觉但绑定了 VL 模型时，解析出的委托端点
  //     { name, provider, baseUrl, apiKey, model } —— 供发图那轮把图识别成文字
  getActiveLlm() {
    const { providers, activeProviderId, activeModelId } = this.getLlm()
    const prov = providers.find((x) => x.id === activeProviderId) || providers[0]
    if (!prov) return null
    const models = prov.models || []
    const model = models.find((x) => x.id === activeModelId) || models[0]
    if (!model) return null
    const nativeVision = !!model.vision
    let visionDelegate = null
    if (!nativeVision && model.visionRef && model.visionRef.providerId && model.visionRef.modelId) {
      const dp = providers.find((x) => x.id === model.visionRef.providerId)
      const dm = dp && (dp.models || []).find((x) => x.id === model.visionRef.modelId)
      if (dp && dm && dm.model) {
        visionDelegate = {
          name: dp.name,
          provider: dp.provider,
          baseUrl: dp.baseUrl,
          apiKey: dp.apiKey,
          model: dm.model
        }
      }
    }
    return { prov, model, nativeVision, visionDelegate }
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
    const conv = loadChats()[id] || null
    if (!conv) return null
    // 读时把图片引用内联为 dataUrl（渲染层只认 dataUrl）。
    const messages = (conv.messages || []).map((m) => {
      if (!m || !Array.isArray(m.images) || !m.images.length) return m
      const images = m.images.map((r) => ({ ...r, dataUrl: readImageDataUrl(r) })).filter((x) => x.dataUrl)
      return { ...m, images }
    })
    return { ...conv, messages }
  },
  save(conv) {
    const all = loadChats()
    // 存时剥离 base64：聊天 JSON 只保留图片引用 {id,name,mime}。
    const messages = ((conv && conv.messages) || []).map((m) => {
      if (!m || !Array.isArray(m.images) || !m.images.length) return m
      const images = m.images.map((im) => ({ id: im.id, name: im.name, mime: im.mime })).filter((im) => im.id)
      return { ...m, images }
    })
    const c = { ...conv, messages, at: Date.now() }
    all[conv.id] = c
    saveChats()
    return c
  },
  remove(id) {
    const all = loadChats()
    const target = all[id]
    delete all[id]
    if (target) {
      // 只删「仅本会话引用」的图片（被其它会话共享的保留）。
      const used = new Set()
      for (const conv of Object.values(all)) {
        for (const m of (conv && conv.messages) || []) {
          for (const r of (m && m.images) || []) if (r && r.id) used.add(r.id)
        }
      }
      const orphans = []
      for (const m of target.messages || []) {
        for (const r of (m && m.images) || []) if (r && r.id && !used.has(r.id)) orphans.push(r)
      }
      if (orphans.length) removeImages(orphans)
    }
    saveChats()
    return true
  }
}
