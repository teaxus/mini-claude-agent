// 视觉聚合（VL delegate）辅助：让无视觉的主模型借用一个 VL 模型处理图片。
//
// 为什么独立于 @mca/model-openai：该适配器只翻译 text / tool 块，会丢弃 image
// 块。识别 / 探测都需要把图片当 image_url 发出去，所以这里走一个专用的非流式
// fetch（chatOnce），与 agent 主循环解耦 —— 聚合只发生在「发图那一轮」这一处。

import zlib from 'node:zlib'

// ── 纯色 PNG 探测图（无依赖，进程内生成）。能看见图的模型会答出颜色；纯文本
//    模型会 400 或答非所问。───────────────────────────────────────────────
function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (~c) >>> 0
}

function pngChunk(type, data) {
  const tb = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0)
  return Buffer.concat([len, tb, data, crc])
}

// size×size 纯色 PNG 的 base64 data URL，默认红色。
export function solidPngDataUrl(size = 32, r = 220, g = 38, b = 38) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: truecolor RGB
  const row = Buffer.alloc(1 + size * 3) // 每行 1 字节 filter + RGB
  for (let x = 0; x < size; x++) {
    row[1 + x * 3] = r
    row[2 + x * 3] = g
    row[3 + x * 3] = b
  }
  const raw = Buffer.concat(Array.from({ length: size }, () => row))
  const png = Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
  return 'data:image/png;base64,' + png.toString('base64')
}

let _probeUrl = null
function probeImage() {
  if (!_probeUrl) _probeUrl = solidPngDataUrl(32, 220, 38, 38)
  return _probeUrl
}

// 从 OpenAI 兼容响应里取出助手文本（兼容多种形状）。
function extractContent(json) {
  const msg = json && json.choices && json.choices[0] && json.choices[0].message
  const content = msg && msg.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('')
  }
  if (msg && typeof msg.reasoning_content === 'string') return msg.reasoning_content
  if (json && typeof json.text === 'string') return json.text
  return ''
}

function endpointOf(baseUrl) {
  const base = (baseUrl || '').replace(/\/+$/, '')
  return /\/chat\/completions$/.test(base) ? base : base + '/chat/completions'
}

// 单次非流式补全（识别 / 探测用）。永不抛错：失败以 { ok:false, error } 返回。
// spec: { baseUrl, apiKey, model }
export async function chatOnce(spec, messages, { maxTokens = 64, timeoutMs = 30000, signal } = {}) {
  const base = (spec && spec.baseUrl) || ''
  if (!base) return { ok: false, ms: 0, content: '', error: '缺少 Base URL' }

  const ac = new AbortController()
  const onAbort = () => ac.abort()
  if (signal) {
    if (signal.aborted) ac.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const t0 = Date.now()

  try {
    const res = await fetch(endpointOf(base), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${(spec && spec.apiKey) || ''}` },
      body: JSON.stringify({ model: spec && spec.model, messages, max_tokens: maxTokens, stream: false }),
      signal: ac.signal
    })
    const ms = Date.now() - t0
    if (!res.ok) {
      let detail = ''
      try {
        detail = await res.text()
      } catch {
        detail = ''
      }
      return { ok: false, ms, status: res.status, content: '', error: `HTTP ${res.status}: ${(detail || '').slice(0, 200)}` }
    }
    const json = await res.json()
    return { ok: true, ms, content: extractContent(json) }
  } catch (e) {
    const ms = Date.now() - t0
    if (ac.signal.aborted && !(signal && signal.aborted)) {
      return { ok: false, ms, content: '', error: `超时（${timeoutMs}ms）` }
    }
    return { ok: false, ms, content: '', error: e && e.message ? e.message : String(e) }
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

// 聚合识别：用 VL 委托把若干图片识别成一段文字。失败抛错（由上层兜底成提示）。
// visionLlm: { baseUrl, apiKey, model }；images: [{ dataUrl, ... }]
export async function describeImages(visionLlm, images, signal) {
  const list = (images || []).filter((im) => im && im.dataUrl)
  if (!list.length) return ''
  const parts = [
    {
      type: 'text',
      text: '请详细、客观地描述下列图片：原样转写其中所有可见文字；说明布局、关键元素，以及表格/图表中的数据。只输出客观描述，不要添加推测。'
    }
  ]
  for (const im of list) parts.push({ type: 'image_url', image_url: { url: im.dataUrl } })
  const r = await chatOnce(visionLlm, [{ role: 'user', content: parts }], {
    maxTokens: 1500,
    timeoutMs: 120000,
    signal
  })
  if (!r.ok) throw new Error('视觉模型识别失败：' + (r.error || ''))
  return (r.content || '').trim() || '(视觉模型未返回内容)'
}

// 视觉能力探测：发一张纯红图问颜色，答出「红/red」即判定支持。
// spec: { baseUrl, apiKey, model } -> { supported, ms, sample?, error? }
export async function probeVision(spec, signal) {
  const r = await chatOnce(
    spec,
    [
      {
        role: 'user',
        content: [
          { type: 'text', text: '这张图片主要是什么颜色？只回答一个颜色词。' },
          { type: 'image_url', image_url: { url: probeImage() } }
        ]
      }
    ],
    { maxTokens: 16, timeoutMs: 30000, signal }
  )
  if (!r.ok) return { supported: false, ms: r.ms, error: r.error }
  const sample = (r.content || '').trim()
  return { supported: /红|red/i.test(sample), ms: r.ms, sample: sample.slice(0, 80) }
}
