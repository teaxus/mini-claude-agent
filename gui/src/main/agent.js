// Agent 桥接：把 mini-claude-agent 核心接到渲染层的 agent:* 事件契约上。
import { createAgent } from '@mca/core'
import { createAnthropicModel } from '@mca/model-anthropic'
import { createOpenAICompatModel } from '@mca/model-openai'
import { createNodeTools } from '@mca/tools-node'
import { DEFAULT_SYSTEM_PROMPT } from '@mca/prompts'
import { configStore } from './store.js'
import { describeImages, probeVision } from './vision.js'

// conversationId -> AbortController，用于 stop()。
const activeRuns = new Map()

function send(wc, channel, payload) {
  if (wc && !wc.isDestroyed()) wc.send(channel, payload)
}

// ctx: { conversationId, project, mode, history:[{role,text}], permissionMode, reasoningEffort, images:[{name,dataUrl,mime}] }
// 注意：permissionMode / reasoningEffort 目前仅随 ctx 传入但不被使用 ——
// 本项目无权限系统，且 @mca/model-anthropic 适配器（已锁定）不发送 reasoning/thinking 参数。
// UI 已据此把「思考等级」标注为暂未生效，避免误导。
export async function sendMessage(wc, ctx, text) {
  const conversationId = ctx && ctx.conversationId
  const images = ctx && Array.isArray(ctx.images) ? ctx.images.filter((x) => x && x.dataUrl) : []
  const active = configStore.getActiveLlm()
  if (!active || !active.prov || !active.prov.apiKey || !active.model || !active.model.model) {
    send(wc, 'agent:error', { message: '尚未配置 LLM（请在设置里添加并选为当前）' })
    send(wc, 'agent:status', { state: 'idle' })
    return
  }

  const { prov, model, nativeVision, visionDelegate } = active
  let lastDebug = null // 捕获最近一次模型响应的形状;空回复时一并显示到 UI

  // 按供应商协议选适配器:anthropic 走 Messages API(/v1/messages);
  // 其余(deepseek/openai/openrouter/moonshot/zhipu/qwen/custom)都是
  // OpenAI Chat Completions 协议(/chat/completions)。
  const client =
    prov.provider === 'anthropic'
      ? createAnthropicModel({ apiKey: prov.apiKey, baseUrl: prov.baseUrl })
      : createOpenAICompatModel({
          apiKey: prov.apiKey,
          baseUrl: prov.baseUrl,
          onDebug: (info) => {
            lastDebug = info
            try {
              console.error('[mca][model-openai] 响应:', JSON.stringify(info).slice(0, 1500))
            } catch {
              console.error('[mca][model-openai] 响应:', info)
            }
          }
        })
  const tools = createNodeTools({ cwd: (ctx && ctx.project) || process.cwd() })

  // history 转换：{role,text} -> Message{ role, content:[{type:'text',text}] }
  const history = ((ctx && ctx.history) || []).map((m) => ({
    role: m.role,
    content: [{ type: 'text', text: m.text }]
  }))

  let emitted = false // 本轮是否产出过可见内容(文本 / 工具),用于「永不静默」
  const onEvent = (e) => {
    if (e.type === 'text_delta') {
      if (e.text) {
        emitted = true
        send(wc, 'agent:delta', { text: e.text })
      }
      return
    }
    if (e.type === 'assistant') {
      const t = (e.content || [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('')
      if (t) {
        emitted = true
        send(wc, 'agent:message', { text: t })
      }
    } else if (e.type === 'tool_result') {
      emitted = true
      const tail = e.output ? ' · ' + String(e.output).slice(0, 80) : ''
      send(wc, 'agent:tool', {
        text: e.name + (e.isError ? ' ✗' : ' ✓') + tail,
        ok: !e.isError
      })
    }
    // 其余类型（tool_use / done）忽略。
  }

  const agent = createAgent({
    client,
    model: model.model,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    tools,
    // maxSteps 不设，继承 core 默认（500）——足够大的防失控上限，
    // 触顶时 RunResult.stopReason 为 "max_steps"，调用方可据此判断是否被截断。
    onEvent
  })

  console.error(`[mca] send → provider=${prov.provider} model=${model.model} base=${prov.baseUrl || '(默认)'}`)
  send(wc, 'agent:status', { state: 'running' })
  const ctrl = new AbortController()
  if (conversationId) activeRuns.set(conversationId, ctrl)

  try {
    // VL 聚合接缝：发图那一轮，把图片按当前模型的视觉能力转成上下文。
    // 无原生视觉但绑定了 VL 委托 → 先把图识别成文字注入主模型本轮输入；主循环 /
    // 适配器完全不感知（仍只收到纯文本）。聚合只在这一处发生。
    let userPrompt = text
    if (images.length) {
      if (visionDelegate) {
        const desc = await describeImages(visionDelegate, images, ctrl.signal)
        send(wc, 'agent:tool', {
          text: `🖼️ 视觉模型 ${visionDelegate.model} 识别 ${images.length} 张图 → 交主模型 ${model.model} 分析`,
          ok: true
        })
        userPrompt = `${text}\n\n【图片识别结果（视觉模型 ${visionDelegate.model} 生成）】\n${desc}`
      } else if (nativeVision) {
        send(wc, 'agent:tool', {
          text: `当前模型声明原生视觉，但本构建的 agent 通道暂未直传图片（仅委托模式已接通），已忽略 ${images.length} 张`,
          ok: false
        })
      } else {
        send(wc, 'agent:tool', {
          text: `当前模型不支持图片，已忽略 ${images.length} 张；可在设置里给它绑定一个视觉模型`,
          ok: false
        })
      }
    }

    const res = await agent.run(userPrompt, { history, signal: ctrl.signal })
    // 永不静默:整轮没产出任何可见内容(没文本、没工具)时给出明确提示,
    // 避免「发了没反应也没报错」。优先用 run() 的最终文本兜底。
    if (!emitted) {
      const finalText = ((res && res.text) || '').trim()
      if (finalText) {
        send(wc, 'agent:message', { text: finalText })
      } else {
        console.error('[mca] 空回复:steps=%s textLen=%s', res && res.steps, ((res && res.text) || '').length)
        let diag = ''
        try {
          diag = lastDebug ? '\n[诊断] 模型响应:' + JSON.stringify(lastDebug).slice(0, 900) : '\n[诊断] 未捕获到响应'
        } catch {
          diag = ''
        }
        send(wc, 'agent:error', {
          message: '模型返回了空内容(无文本、无工具调用)。' + diag
        })
      }
    }
    // run() 累加了本轮多步调用的 token 用量，结束后一次性回传给渲染层。
    const u = (res && res.usage) || { inputTokens: 0, outputTokens: 0 }
    const prompt = u.inputTokens || 0
    const completion = u.outputTokens || 0
    send(wc, 'agent:usage', { prompt, completion, total: prompt + completion })
  } catch (e) {
    if (!ctrl.signal.aborted) console.error('[mca] agent 出错:', e)
    if (ctrl.signal.aborted) {
      send(wc, 'agent:error', { message: '已停止生成', kind: 'stopped' })
    } else {
      send(wc, 'agent:error', { message: 'Agent 出错：' + (e && e.message ? e.message : String(e)) })
    }
  } finally {
    if (conversationId) activeRuns.delete(conversationId)
    send(wc, 'agent:status', { state: 'idle' })
  }
}

export function abortRun(conversationId) {
  const ctrl = activeRuns.get(conversationId)
  if (ctrl) ctrl.abort()
  return true
}

// 渲染层每次都带完整 history，主进程无需维护会话状态，故为空实现。
export function resetConversation() {
  return true
}

export function respondPermission() {
  // 本项目暂无权限系统。
  return true
}

// 拉取供应商可用模型列表。
// - anthropic: GET {baseUrl}/v1/models（x-api-key + anthropic-version）
// - 其它（openai 兼容：openai/deepseek/openrouter/moonshot/zhipu/qwen/custom）: GET {baseUrl}/models（Bearer）
// 返回 { ok:true, models:string[] } 或 { ok:false, error }。调用方已做容错（仅提示不报错）。
export async function listModels(cfg) {
  const provider = (cfg && cfg.provider) || ''
  const apiKey = (cfg && cfg.apiKey) || ''
  let baseUrl = (cfg && cfg.baseUrl) || ''
  if (!apiKey) return { ok: false, error: '请先填写 API Key' }
  if (!baseUrl) return { ok: false, error: '请先填写 Base URL' }
  baseUrl = baseUrl.replace(/\/+$/, '')

  const isAnthropic = provider === 'anthropic'
  // anthropic 的 baseUrl 通常不含 /v1；openai 兼容端点的 baseUrl 一般已含 /v1。
  const url = isAnthropic ? `${baseUrl}/v1/models?limit=1000` : `${baseUrl}/models`
  const headers = isAnthropic
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { authorization: `Bearer ${apiKey}` }

  try {
    const res = await fetch(url, { method: 'GET', headers })
    if (!res.ok) {
      let detail = ''
      try {
        detail = await res.text()
      } catch {
        detail = ''
      }
      return { ok: false, error: `HTTP ${res.status} ${res.statusText}${detail ? ' · ' + detail.slice(0, 160) : ''}` }
    }
    const data = await res.json()
    // anthropic: { data:[{id}] }；openai 兼容: { data:[{id}] }。两者都取 data[].id。
    const arr = Array.isArray(data && data.data) ? data.data : Array.isArray(data) ? data : []
    const models = arr
      .map((m) => (typeof m === 'string' ? m : m && (m.id || m.model || m.name)))
      .filter((s) => typeof s === 'string' && s)
    if (!models.length) return { ok: false, error: '接口未返回任何模型' }
    return { ok: true, models }
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) }
  }
}

// 测试一套 LLM 配置:用 agent 同款适配器发真实请求,验证整条链路,检测工具调用,
// 并可选探测视觉能力（cfg.probeVision，仅 OpenAI 兼容端点真正发图）。
// cfg: { provider, baseUrl, apiKey, model, probeVision? }
//  -> { ok:true, reply, toolSupport, vision? } | { ok:false, error }
export async function testLlm(cfg) {
  const provider = (cfg && cfg.provider) || ''
  const apiKey = (cfg && cfg.apiKey) || ''
  const baseUrl = (cfg && cfg.baseUrl) || ''
  const model = (cfg && cfg.model) || ''
  if (!apiKey) return { ok: false, error: '请先填写 API Key' }
  if (!model) return { ok: false, error: '请先选择 / 填写模型' }

  const client =
    provider === 'anthropic'
      ? createAnthropicModel({ apiKey, baseUrl })
      : createOpenAICompatModel({ apiKey, baseUrl })

  // ① 连通性 + 取回复(整条链路:协议 / base / key / 模型名)。
  let reply = ''
  try {
    const res = await client.complete({
      model,
      system: '',
      messages: [{ role: 'user', content: [{ type: 'text', text: '连通性测试,请只回复:ok' }] }],
      tools: [],
      maxTokens: 16
    })
    reply = (res.content || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim()
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) }
  }

  // ② 工具调用检测(启发式):给一个工具并明确要求调用,看是否真返回 tool_use。
  //    不支持工具的端点(如部分 MaaS 部署)会无视工具、只回文字 -> toolSupport=false。
  let toolSupport = false
  try {
    const probe = await client.complete({
      model,
      system: '',
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: '请调用 echo_probe 工具,参数 text 传 "ok"。必须调用工具,不要用文字回答。' }]
        }
      ],
      tools: [
        {
          name: 'echo_probe',
          description: '回显输入的文本',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
        }
      ],
      maxTokens: 64
    })
    toolSupport = (probe.content || []).some((b) => b.type === 'tool_use')
  } catch {
    toolSupport = false
  }

  // ③ 视觉能力探测（可选）：发一张纯红图问颜色。anthropic 默认视为支持
  //    （Claude 系原生视觉），不另发探测；其余走 OpenAI 兼容 image_url 探测。
  let vision
  if (cfg && cfg.probeVision) {
    vision =
      provider === 'anthropic'
        ? { supported: true, note: 'anthropic 原生视觉' }
        : await probeVision({ baseUrl, apiKey, model })
  }

  return { ok: true, reply: reply.slice(0, 120), toolSupport, ...(vision ? { vision } : {}) }
}
