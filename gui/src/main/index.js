import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import { configStore, chatStore } from './store.js'
import { saveImages as saveChatImages } from './chat-image-store.js'
import * as agent from './agent.js'

// 固定 app 名，使配置存储路径稳定（userData/MCA-GUI）。
app.setName('MCA-GUI')

const windows = new Set()

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  windows.add(win)
  win.on('closed', () => windows.delete(win))
  win.once('ready-to-show', () => win.show())

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

function registerIpc() {
  // 配置
  ipcMain.handle('config:getAll', () => configStore.getAll())
  ipcMain.handle('config:get', (_e, key) => configStore.get(key))
  ipcMain.handle('config:set', (_e, key, value) => configStore.set(key, value))

  // LLM 供应商 / 模型
  ipcMain.handle('llm:getAll', () => configStore.getLlm())
  ipcMain.handle('llm:save', (_e, providers, activeProviderId, activeModelId) =>
    configStore.saveLlm(providers, activeProviderId, activeModelId)
  )
  ipcMain.handle('llm:setActive', (_e, providerId, modelId) => configStore.setActiveLlm(providerId, modelId))
  ipcMain.handle('llm:isConfigured', () => configStore.isLlmConfigured())
  ipcMain.handle('llm:listModels', (_e, cfg) => agent.listModels(cfg))
  ipcMain.handle('llm:test', (_e, cfg) => agent.testLlm(cfg))

  // 会话持久化
  ipcMain.handle('chat:list', (_e, mode, project) => chatStore.list(mode, project))
  ipcMain.handle('chat:get', (_e, id) => chatStore.get(id))
  ipcMain.handle('chat:save', (_e, conv) => chatStore.save(conv))
  ipcMain.handle('chat:saveImages', (_e, images) => saveChatImages(images))
  ipcMain.handle('chat:remove', (_e, id) => chatStore.remove(id))

  // 项目（本项目无多工作空间）
  ipcMain.handle('project:recent', () => [])

  // Agent
  ipcMain.handle('agent:send', (e, ctx, text) => agent.sendMessage(e.sender, ctx, text))
  ipcMain.handle('agent:abort', (_e, conversationId) => agent.abortRun(conversationId))
  ipcMain.handle('agent:reset', (_e, conversationId) => agent.resetConversation(conversationId))
  ipcMain.handle('agent:respondPermission', (_e, id, decision) => agent.respondPermission(id, decision))

  // 日志（极简）
  ipcMain.handle('log:tail', () => '')
  ipcMain.handle('log:reveal', () => {})
}

app.whenReady().then(() => {
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
