import { contextBridge, ipcRenderer } from 'electron'

// 主进程 -> 渲染层 事件频道白名单。只有列表内的频道允许 on() 订阅。
const RECEIVE_CHANNELS = [
  'agent:status', // 运行状态 running/idle
  'agent:message', // 助手文本回复
  'agent:tool', // 工具调用结果摘要
  'agent:error', // 错误 / 停止
  'agent:usage', // 本轮 token 用量（run 结束后一次性回传）
  // 以下为未来预留频道（当前主进程不发送，渲染层可不订阅）：
  'agent:delta', // 流式增量（适配器为非流式，暂未启用）
  'agent:permission' // 权限询问（本项目无权限系统，暂未启用）
]

const api = {
  config: {
    getAll: () => ipcRenderer.invoke('config:getAll'),
    get: (key) => ipcRenderer.invoke('config:get', key),
    set: (key, value) => ipcRenderer.invoke('config:set', key, value)
  },
  llm: {
    getAll: () => ipcRenderer.invoke('llm:getAll'),
    save: (providers, activeProviderId, activeModelId) =>
      ipcRenderer.invoke('llm:save', providers, activeProviderId, activeModelId),
    setActive: (providerId, modelId) => ipcRenderer.invoke('llm:setActive', providerId, modelId),
    listModels: (cfg) => ipcRenderer.invoke('llm:listModels', cfg),
    test: (cfg) => ipcRenderer.invoke('llm:test', cfg),
    isConfigured: () => ipcRenderer.invoke('llm:isConfigured')
  },
  chat: {
    list: (mode, project) => ipcRenderer.invoke('chat:list', mode, project),
    get: (id) => ipcRenderer.invoke('chat:get', id),
    save: (conv) => ipcRenderer.invoke('chat:save', conv),
    saveImages: (images) => ipcRenderer.invoke('chat:saveImages', images),
    remove: (id) => ipcRenderer.invoke('chat:remove', id)
  },
  project: {
    recent: () => ipcRenderer.invoke('project:recent')
  },
  agent: {
    send: (ctx, text) => ipcRenderer.invoke('agent:send', ctx, text),
    stop: (conversationId) => ipcRenderer.invoke('agent:abort', conversationId),
    reset: (conversationId) => ipcRenderer.invoke('agent:reset', conversationId),
    respondPermission: (id, decision) => ipcRenderer.invoke('agent:respondPermission', id, decision)
  },
  log: {
    tail: (n) => ipcRenderer.invoke('log:tail', n),
    reveal: () => ipcRenderer.invoke('log:reveal')
  },
  on: (channel, cb) => {
    if (!RECEIVE_CHANNELS.includes(channel)) return () => {}
    const listener = (_e, ...args) => cb(...args)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

contextBridge.exposeInMainWorld('mca', api)
