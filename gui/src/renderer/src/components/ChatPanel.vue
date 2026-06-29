<template>
  <aside class="cp">
    <header class="cp__head">
      <el-icon :style="{ color: accentColor }"><ChatDotRound /></el-icon>
      <el-dropdown v-if="full" trigger="click" class="cp__conv-dd" @command="switchConv">
        <span class="cp__conv">
          <span class="cp__conv-txt">{{ currentTitle }}</span><el-icon><ArrowDown /></el-icon>
        </span>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-for="c in conversations" :key="c.id" :command="c.id">
              {{ c.title || '新会话' }}
            </el-dropdown-item>
            <el-dropdown-item v-if="!conversations.length" disabled>暂无会话</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <span v-else class="cp__conv">Agent</span>
      <div class="cp__head-acts">
        <el-icon v-if="full" title="新会话" @click="newConversation"><Plus /></el-icon>
        <el-icon v-if="full && conversationId" title="删除会话" @click="deleteConv"><Delete /></el-icon>
        <el-icon v-if="full" title="Agent 日志" @click="openLog"><Document /></el-icon>
      </div>
    </header>

    <Splitpanes horizontal class="cp__body">
      <Pane :size="74" min-size="30">
        <div ref="listEl" class="cp__list">
          <div v-if="!messages.length && full" class="cp__empty">
            描述你想要的改动，Agent 会直接读写文件并执行命令。
          </div>
          <template v-for="(m, i) in messages" :key="i">
            <div v-if="m.role === 'tool'" class="tool" :class="{ bad: m.ok === false }">
              <el-icon><Tools /></el-icon><span>{{ m.text }}</span>
            </div>
            <div v-else-if="m.role === 'error'" class="errline" :class="{ 'errline--muted': m.kind === 'stopped' }">
              <el-icon><WarningFilled /></el-icon><span class="errline__txt">{{ m.text }}</span>
              <button v-if="full" class="errline__retry" :disabled="busy" @click="retryLast">重试</button>
            </div>
            <div v-else class="msg" :class="`msg--${m.role}`">
              <div class="msg__bubble" :class="`msg__bubble--${m.role}`">
                <div v-if="m.role === 'assistant'" class="md" v-html="render(m.text)" />
                <template v-else>
                  <div v-if="m.images && m.images.length" class="msg__imgs">
                    <el-image
                      v-for="(im, ii) in m.images"
                      :key="ii"
                      :src="im.dataUrl"
                      :preview-src-list="m.images.map((x) => x.dataUrl)"
                      :initial-index="ii"
                      fit="cover"
                      preview-teleported
                      hide-on-click-modal
                      class="msg__img"
                    />
                  </div>
                  <span v-if="m.text" class="msg__txt">{{ m.text }}</span>
                </template>
              </div>
              <div class="msg__acts">
                <el-icon title="拷贝" @click="copy(m)"><CopyDocument /></el-icon>
                <el-icon title="删除" @click="remove(i)"><Delete /></el-icon>
                <el-icon title="fork 为新会话" @click="fork(i)"><Share /></el-icon>
                <el-icon
                  v-if="m.role === 'user'"
                  title="撤回到此条并编辑：取回这条到输入框，删除它及之后的消息"
                  @click="restart(i)"
                ><RefreshLeft /></el-icon>
              </div>
            </div>
          </template>
          <div v-if="busy && !streamingNow" class="thinking">
            <span class="dot" /><span class="dot" /><span class="dot" /> Agent 思考中…
          </div>
        </div>
      </Pane>

      <Pane :size="26" min-size="14">
        <div class="cp__compose">
          <div class="cp__box">
            <div v-if="attachments.length" class="cp__attach">
              <div v-for="(a, ai) in attachments" :key="ai" class="cp__attach-item">
                <img :src="a.dataUrl" class="cp__attach-thumb" alt="" />
                <span class="cp__attach-x" title="移除" @click="attachments.splice(ai, 1)">×</span>
              </div>
            </div>
            <textarea
              ref="inputEl"
              v-model="draft"
              class="cp__input"
              :placeholder="busy ? 'Agent 处理中…' : '输入消息（Enter 发送，Shift+Enter 换行）'"
              :disabled="busy"
              @keydown="onKeydown"
              @compositionstart="composing = true"
              @compositionend="composing = false"
            />
            <div class="cp__tools">
              <el-dropdown v-if="full" trigger="click" popper-class="cp-perm-pop" @command="switchPermMode">
                <span
                  class="cp__perm"
                  :class="'cp__perm--' + cfg.permissionMode"
                  :title="'操作权限：' + permMode.label + ' · ' + permMode.hint"
                >
                  <el-icon><component :is="permMode.icon" /></el-icon>{{ permMode.label }}
                </span>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-for="m in PERM_MODES" :key="m.id" :command="m.id">
                      <span class="cp__perm-row" :class="{ 'is-active': m.id === cfg.permissionMode }">
                        <el-icon><component :is="m.icon" /></el-icon>
                        <b>{{ m.label }}</b>
                        <i>{{ m.hint }}</i>
                        <el-icon v-if="m.id === cfg.permissionMode" class="cp__perm-tick"><Check /></el-icon>
                      </span>
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
              <el-dropdown v-if="full" trigger="click" popper-class="cp-perm-pop" @command="switchThink">
                <span
                  class="cp__perm"
                  :class="{ 'cp__perm--think': cfg.reasoningEffort !== 'default' }"
                  :title="'思考等级：' + thinkLevel.label + ' · ' + thinkLevel.hint"
                >
                  <el-icon><Cpu /></el-icon>{{ thinkLevel.label }}
                </span>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-for="t in THINK_LEVELS" :key="t.id" :command="t.id">
                      <span class="cp__perm-row" :class="{ 'is-active': t.id === cfg.reasoningEffort }">
                        <b>{{ t.label }}</b>
                        <i>{{ t.hint }}</i>
                        <el-icon v-if="t.id === cfg.reasoningEffort" class="cp__perm-tick"><Check /></el-icon>
                      </span>
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>

              <el-icon
                v-if="full"
                class="cp__imgbtn"
                :title="
                  cfg.activeLlm && cfg.activeLlm.vision
                    ? '添加图片'
                    : '添加图片（当前模型无视觉，可在「配置 LLM」给它绑定一个视觉模型）'
                "
                @click="pickImages"
              ><Picture /></el-icon>
              <input ref="fileEl" type="file" accept="image/*" multiple style="display: none" @change="onPickImages" />

              <div class="cp__tools-right">
                <el-popover
                  v-if="full && usage.total"
                  trigger="hover"
                  placement="top"
                  :width="208"
                  popper-class="cp-usage-pop"
                >
                  <template #reference>
                    <span class="cp__usage">Σ {{ fmtTok(usage.total) }}</span>
                  </template>
                  <div class="cp-usage-card">
                    <div class="cp-usage-card__title">本会话用量</div>
                    <div class="cp-usage-card__row"><span>↑ 输入</span><b>{{ usage.prompt.toLocaleString() }}</b></div>
                    <div class="cp-usage-card__row"><span>↓ 输出</span><b>{{ usage.completion.toLocaleString() }}</b></div>
                    <div class="cp-usage-card__row cp-usage-card__sum"><span>Σ 合计</span><b>{{ usage.total.toLocaleString() }}</b></div>
                    <div v-if="costText" class="cp-usage-card__row cp-usage-card__cost"><span>估算花费</span><b>{{ costText }}</b></div>
                    <div v-else class="cp-usage-card__hint">在「配置 LLM」填写单价后显示花费</div>
                  </div>
                </el-popover>
                <span
                  v-if="cfg.activeLlm && cfg.activeLlm.visionDelegate"
                  class="cp__vl"
                  :title="'视觉委托：' + cfg.activeLlm.visionDelegate.name + ' / ' + cfg.activeLlm.visionDelegate.model"
                >VL</span>
                <el-dropdown v-if="full" trigger="click" popper-class="cp-model-pop" @command="onPickModel">
                  <span class="cp__model" :title="activeLlmTitle">{{ activeLlmLabel }}<el-icon><ArrowDown /></el-icon></span>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <template v-for="p in cfg.providers" :key="p.id">
                        <el-dropdown-item disabled class="cp-model-group">{{ p.name }}</el-dropdown-item>
                        <el-dropdown-item
                          v-for="m in p.models || []"
                          :key="p.id + '/' + m.id"
                          :command="p.id + '/' + m.id"
                          :class="{ 'is-active': p.id === cfg.activeProviderId && m.id === cfg.activeModelId }"
                          class="cp-model-item"
                        >{{ m.model }}</el-dropdown-item>
                      </template>
                      <el-dropdown-item v-if="!cfg.providers.length" disabled>未配置</el-dropdown-item>
                      <el-dropdown-item divided command="__settings">配置 LLM…</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
                <span v-else class="cp__model">{{ activeLlmLabel }}</span>
                <el-icon
                  class="cp__send"
                  :style="{ background: busy ? 'var(--wv-danger)' : accentColor }"
                  :title="busy ? '停止生成' : '发送'"
                  @click="busy ? stop() : send()"
                >
                  <component :is="busy ? 'VideoPause' : 'Promotion'" />
                </el-icon>
              </div>
            </div>
          </div>
        </div>
      </Pane>
    </Splitpanes>

    <el-dialog
      v-model="logViewer.show"
      title="Agent 日志"
      width="72%"
      align-center
      class="cp-log-dialog"
    >
      <pre class="cp-log__pre">{{ logViewer.text || '（暂无日志，发起一次对话后再来看）' }}</pre>
      <template #footer>
        <el-button @click="refreshLog">刷新</el-button>
        <el-button @click="revealLog">在文件夹中显示</el-button>
        <el-button type="primary" @click="logViewer.show = false">关闭</el-button>
      </template>
    </el-dialog>
  </aside>
</template>

<script setup>
import { ref, reactive, computed, nextTick, onMounted, onBeforeUnmount, inject, watch } from 'vue'
import { Splitpanes, Pane } from 'splitpanes'
import { marked } from 'marked'
import { ElMessage } from 'element-plus'
import { useConfigStore } from '../stores/config'
import { chatBus } from '../lib/chat-bus'

const props = defineProps({
  accent: { type: String, default: 'cyan' },
  context: { type: Object, default: () => ({}) }
})

const bridge = globalThis.mca
const full = Boolean(bridge && bridge.agent && bridge.chat)
const mode = computed(() => props.context.mode || '')
// 本项目无多工作空间，project 恒为空串。
const project = computed(() => props.context.project || '')

const cfg = useConfigStore()
const openSettings = inject('openLlmSetup', () => {})
// 聊天框只显示模型名；供应商仅作为 hover 提示（便于区分不同供应商下的同名模型）。
const activeLlmLabel = computed(() => {
  const m = cfg.activeModel
  return (m && m.model) || '未配置 LLM'
})
const activeLlmTitle = computed(() => {
  const p = cfg.activeProvider
  const m = cfg.activeModel
  if (!p || !m) return '未配置 LLM'
  return `${p.name} · ${m.model}`
})

function onPickModel(cmd) {
  if (cmd === '__settings') return openSettings()
  const [pid, mid] = String(cmd).split('/')
  if (pid && mid) cfg.setActive(pid, mid)
}

// 操作权限模式（仅存 config，本项目暂无权限系统，故各项均不影响实际执行）。
const PERM_MODES = [
  { id: 'ask', label: '询问权限', icon: 'Lock', hint: '逐项询问' },
  { id: 'acceptEdits', label: '接受编辑', icon: 'EditPen', hint: '仅命令才问' },
  { id: 'auto', label: '自动执行', icon: 'MagicStick', hint: '基本不问' },
  { id: 'bypass', label: '绕过权限', icon: 'Unlock', hint: '全部不问' },
  { id: 'plan', label: '计划模式', icon: 'Reading', hint: '只读不改' }
]
const permMode = computed(() => PERM_MODES.find((m) => m.id === cfg.permissionMode) || PERM_MODES[0])
function switchPermMode(id) {
  cfg.setPermissionMode(id)
}

// 思考等级（推理模型的 reasoning_effort）。默认 = 不设置，交给模型自身默认。
// 说明：当前 Anthropic 适配器（已锁定）尚未发送 reasoning/thinking 参数，此选项暂不影响请求，
// 仅作偏好持久化；待适配器支持后即可生效。hint 已据此标注「暂未生效」。
const THINK_LEVELS = [
  { id: 'default', label: '默认', hint: '跟随模型默认（暂未生效）' },
  { id: 'low', label: '低', hint: '更快更省，少推理（暂未生效）' },
  { id: 'medium', label: '中', hint: '推理与速度平衡（暂未生效）' },
  { id: 'high', label: '高', hint: '更深推理，更慢更贵（暂未生效）' }
]
const thinkLevel = computed(() => THINK_LEVELS.find((t) => t.id === cfg.reasoningEffort) || THINK_LEVELS[0])
function switchThink(id) {
  cfg.setReasoningEffort(id)
}

// 本会话 token 用量（多步调用累加），可选按当前 LLM 单价估算花费
const usage = reactive({ prompt: 0, completion: 0, total: 0 })
function fmtTok(n) {
  if (!n) return '0'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k'
  return String(n)
}
const costText = computed(() => {
  const l = cfg.activeLlm
  const pin = Number(l && l.priceIn) || 0
  const pout = Number(l && l.priceOut) || 0
  if (!l || (!pin && !pout)) return ''
  const cost = (usage.prompt / 1e6) * pin + (usage.completion / 1e6) * pout
  return (l.currency || '¥') + cost.toFixed(cost >= 1 ? 2 : 4)
})
function resetUsage(src) {
  const t = src || {}
  usage.prompt = t.prompt || 0
  usage.completion = t.completion || 0
  usage.total = t.total || 0
}

const accentColor = computed(
  () => ({ cyan: 'var(--wv-accent)', purple: 'var(--wv-accent-2)', green: 'var(--wv-success)' }[props.accent])
)

const draft = ref('')
const inputEl = ref(null)
const fileEl = ref(null)
const attachments = ref([]) // 待发送的图片附件 [{kind:'image',name,dataUrl,mime}]
const composing = ref(false)
const listEl = ref(null)
const busy = ref(false)
const messages = reactive([])
const conversations = ref([])
const conversationId = ref(null)

const currentTitle = computed(() => {
  const c = conversations.value.find((x) => x.id === conversationId.value)
  return c ? c.title || '新会话' : '新会话'
})

const tail = computed(() => messages[messages.length - 1] || null)
const streamingNow = computed(() => Boolean(tail.value && tail.value.role === 'assistant' && tail.value.streaming))

// 流式：取/建当前正在生长的 assistant 气泡（返回响应式代理，可直接 += 文本）。
// 本项目模型适配器是非流式的（无 agent:delta），但保留逻辑以兼容未来流式。
function openStream() {
  const last = messages[messages.length - 1]
  if (last && last.role === 'assistant' && last.streaming) return last
  messages.push({ role: 'assistant', text: '', streaming: true })
  return messages[messages.length - 1]
}
function closeStream() {
  const last = messages[messages.length - 1]
  if (last && last.role === 'assistant' && last.streaming) last.streaming = false
}

marked.setOptions({ breaks: true })
const render = (t) => marked.parse(t || '')

function newId() {
  return globalThis.crypto?.randomUUID ? crypto.randomUUID() : 'conv-' + Date.now()
}

let offs = []
let offBus = null
onMounted(async () => {
  // 其它视图经总线投递指令到本聊天框；填入输入框并按需直接发送。
  offBus = chatBus.on(({ text, send: doSend }) => {
    draft.value = text
    if (doSend) send()
  })
  if (full) {
    offs = [
      bridge.on('agent:delta', (d) => {
        if (!d || !d.text) return
        const s = openStream()
        s.text += d.text
        busy.value = true
        scrollDown()
      }),
      bridge.on('agent:message', (m) => {
        const last = messages[messages.length - 1]
        if (last && last.role === 'assistant' && last.streaming) {
          last.text = m.text
          last.streaming = false
        } else {
          messages.push({ role: 'assistant', text: m.text })
        }
        busy.value = false
        persist()
        scrollDown()
      }),
      bridge.on('agent:tool', (t) => {
        closeStream()
        messages.push({ role: 'tool', text: t.text, ok: t.ok })
        persist()
        scrollDown()
      }),
      bridge.on('agent:usage', (u) => {
        usage.prompt += u.prompt || 0
        usage.completion += u.completion || 0
        usage.total += u.total || 0
      }),
      bridge.on('agent:status', (s) => {
        busy.value = s.state !== 'idle'
      }),
      bridge.on('agent:error', (e) => {
        closeStream()
        messages.push({ role: 'error', text: e.message, kind: e.kind })
        busy.value = false
        persist()
        scrollDown()
      })
    ]
    await refreshList()
    if (conversations.value.length) await openConversation(conversations.value[0].id)
    else startNew()
  } else {
    messages.push(
      { role: 'user', text: '把表格改成分页' },
      { role: 'assistant', text: '已加分页，每页 `20` 条。' }
    )
  }
})
onBeforeUnmount(() => {
  offs.forEach((off) => off && off())
  offBus && offBus()
})

async function refreshList() {
  if (!full) return
  // 本项目 project 恒为空串，后端不按工作空间过滤，列出该模式下全部会话。
  conversations.value = await bridge.chat.list(mode.value, project.value)
}

watch([mode, project], async () => {
  if (!full) return
  await refreshList()
  if (conversations.value.length) await openConversation(conversations.value[0].id)
  else startNew()
})
function startNew() {
  conversationId.value = newId()
  messages.splice(0)
  resetUsage()
  if (full) bridge.agent.reset(conversationId.value)
}
async function newConversation() {
  startNew()
  await refreshList()
}
async function openConversation(id) {
  const c = await bridge.chat.get(id)
  conversationId.value = id
  messages.splice(0, messages.length, ...((c && c.messages) || []))
  resetUsage(c && c.tokens)
  scrollDown()
}
function switchConv(id) {
  if (id !== conversationId.value) openConversation(id)
}
async function deleteConv() {
  if (!conversationId.value) return
  await bridge.chat.remove(conversationId.value)
  await refreshList()
  if (conversations.value.length) await openConversation(conversations.value[0].id)
  else startNew()
}

function deriveTitle() {
  const firstUser = messages.find((m) => m.role === 'user')
  return firstUser ? firstUser.text.replace(/\s+/g, ' ').slice(0, 30) : '新会话'
}
// 入库前清洗：流式标记为渲染态不入库；图片只保留引用 {id,name,mime}（base64 永不进 chats.json）。
function cleanMsg(m) {
  const o = { role: m.role, text: m.text }
  if (m.ok !== undefined) o.ok = m.ok
  if (Array.isArray(m.images) && m.images.length) {
    o.images = m.images.map((im) => ({ id: im.id, name: im.name, mime: im.mime })).filter((im) => im.id)
  }
  return o
}
async function persist() {
  if (!full) return
  const clean = messages.map(cleanMsg)
  if (!clean.length) return
  await bridge.chat.save({
    id: conversationId.value,
    title: deriveTitle(),
    mode: mode.value,
    project: project.value,
    messages: clean,
    tokens: { prompt: usage.prompt, completion: usage.completion, total: usage.total }
  })
  refreshList()
}

function onKeydown(e) {
  if (e.key !== 'Enter') return
  if (e.isComposing || composing.value || e.shiftKey) return
  e.preventDefault()
  send()
}

// 选图：触发隐藏 file input；读为 dataURL 暂存到 attachments，发送时一并带上。
function pickImages() {
  if (fileEl.value) fileEl.value.click()
}
function onPickImages(e) {
  const files = (e.target && e.target.files) || []
  for (const f of files) {
    if (!f.type || !f.type.startsWith('image/')) continue
    const reader = new FileReader()
    reader.onload = () =>
      attachments.value.push({ kind: 'image', name: f.name, dataUrl: String(reader.result), mime: f.type })
    reader.readAsDataURL(f)
  }
  if (e.target) e.target.value = ''
}

async function send() {
  const text = draft.value.trim()
  // 图片附件（纯值，结构化克隆安全）：允许「只发图、无文字」。
  const images = attachments.value
    .filter((a) => a.kind === 'image' && a.dataUrl)
    .map((a) => ({ name: String(a.name || ''), dataUrl: String(a.dataUrl), mime: String(a.mime || '') }))
  if ((!text && !images.length) || busy.value) return
  if (full) {
    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, text: m.text }))
    const um = { role: 'user', text, ...(images.length ? { images: images.map((im) => ({ ...im })) } : {}) }
    messages.push(um)
    draft.value = ''
    attachments.value = []
    // 图片落盘换引用 id（chats.json 只存引用，base64 不进库）；失败则仅内存可见。
    if (images.length) {
      try {
        const refs = await bridge.chat.saveImages(images)
        um.images = um.images.map((im, i) => ({ ...im, id: refs[i] && refs[i].id }))
      } catch {
        /* 落盘失败：仍可显示，但本条图片不会持久化 */
      }
    }
    persist()
    await nextTick()
    scrollDown()
    busy.value = true
    const onStartError = (e) => {
      busy.value = false
      messages.push({ role: 'error', text: '无法启动 Agent：' + ((e && e.message) || e) })
      persist()
      scrollDown()
    }
    // ctx 必须是「可结构化克隆」的纯数据：直接经 ipcRenderer.invoke 传 Vue 响应式 Proxy 会
    // **同步**抛 DataCloneError（不是 reject），导致 busy 永久卡死。故展开成纯值，
    // 并同时兜住「同步抛错」与「异步 reject」两种失败。
    try {
      const ctx = {
        conversationId: conversationId.value,
        project: project.value,
        mode: mode.value,
        history,
        permissionMode: cfg.permissionMode,
        reasoningEffort: cfg.reasoningEffort,
        ...(images.length ? { images } : {})
      }
      const p = bridge.agent.send(ctx, text)
      if (p && typeof p.catch === 'function') p.catch(onStartError)
    } catch (e) {
      onStartError(e)
    }
  } else {
    messages.push({ role: 'user', text, ...(images.length ? { images } : {}) })
    draft.value = ''
    attachments.value = []
    await nextTick()
    scrollDown()
  }
}

// 手动停止当前生成（中断 LLM 请求）；停止后可「重试」。
function stop() {
  if (!full || !busy.value) return
  bridge.agent.stop(conversationId.value)
}

// Agent 日志查看器：应用内直接展示最近日志，另提供「在文件夹中显示」。
const logViewer = reactive({ show: false, text: '' })
function fmtLog(raw) {
  return (raw || '')
    .split('\n')
    .filter(Boolean)
    .reverse()
    .map((l) => {
      try {
        const o = JSON.parse(l)
        const time = (o.t || '').slice(11, 19)
        // eslint-disable-next-line no-unused-vars
        const { t, scope, event, ...rest } = o
        const extra = Object.keys(rest).length ? '  ' + JSON.stringify(rest) : ''
        return `${time}  ${event}${extra}`
      } catch {
        return l
      }
    })
    .join('\n')
}
async function openLog() {
  if (!full) return
  if (!bridge.log) return ElMessage.error('日志功能未生效，请彻底重启应用')
  try {
    logViewer.text = fmtLog(await bridge.log.tail(800))
    logViewer.show = true
  } catch {
    ElMessage.error('读取日志失败，请彻底重启应用')
  }
}
async function refreshLog() {
  try {
    logViewer.text = fmtLog(await bridge.log.tail(800))
  } catch {
    /* ignore */
  }
}
function revealLog() {
  bridge.log?.reveal?.().catch?.(() => ElMessage.error('无法定位日志文件'))
}

// 重试：撤回到最后一条用户消息（连同其后的残缺回复 / 报错行一并移除），重置会话后按原文重发。
function retryLast() {
  if (busy.value) return
  let li = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      li = i
      break
    }
  }
  if (li < 0) return
  const text = messages[li].text
  messages.splice(li)
  if (full) bridge.agent.reset(conversationId.value)
  draft.value = text
  send()
}

function scrollDown() {
  nextTick(() => {
    if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
  })
}
function copy(m) {
  navigator.clipboard?.writeText(m.text)
  ElMessage.success('已拷贝')
}
function remove(i) {
  messages.splice(i, 1)
  persist()
}
async function fork(i) {
  // 保留 images（含 dataUrl）供 fork 后即时显示；persist 时 cleanMsg 会剥成引用入库。
  const slice = messages.slice(0, i + 1).map((m) => ({
    role: m.role,
    text: m.text,
    ...(m.ok !== undefined ? { ok: m.ok } : {}),
    ...(Array.isArray(m.images) && m.images.length ? { images: m.images } : {})
  }))
  startNew()
  messages.push(...slice)
  await persist()
  await refreshList()
  ElMessage.success('已 fork 为新会话')
}
// 撤回到自己的某条消息并编辑：把该条取回输入框，删除它及其之后的所有消息，重置 Agent 会话，待编辑后重发。
function restart(i) {
  const m = messages[i]
  if (!m || m.role !== 'user') return
  draft.value = m.text
  messages.splice(i)
  if (full) bridge.agent.reset(conversationId.value)
  persist()
  nextTick(() => inputEl.value && inputEl.value.focus())
  ElMessage.info('已撤回到此条，可编辑后重新发送')
}
</script>

<style scoped lang="less">
.cp {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--wv-bg-deep);
}
.cp__head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--wv-border-soft);
  flex: none;
}
.cp__conv-dd {
  min-width: 0;
}
.cp__conv {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  font-weight: 500;
  color: var(--wv-text-strong);
  cursor: pointer;
  max-width: 240px;
  min-width: 0;
  outline: none;
  .el-icon {
    flex: none;
    font-size: 13px;
  }
}
.cp__conv-txt {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.cp__head-acts {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--wv-text-muted);
  .el-icon {
    cursor: pointer;
    font-size: 15px;
    &:hover {
      color: var(--wv-cyan-text);
    }
  }
}
.cp__model {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 130px;
  font-size: 11px;
  color: var(--wv-text-dim);
  cursor: pointer;
  outline: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  &:hover {
    color: var(--wv-cyan-text);
  }
  .el-icon {
    font-size: 12px;
    flex: none;
  }
}
.cp__usage {
  font-family: var(--wv-font-mono);
  font-size: 11px;
  color: var(--wv-text-dim);
  white-space: nowrap;
  cursor: help;
  &:hover {
    color: var(--wv-cyan-text);
  }
}
.cp__tools-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px 10px;
}
.cp__perm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  line-height: 1;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--wv-border);
  background: var(--wv-bg-deep);
  color: var(--wv-text-muted);
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  .el-icon {
    font-size: 12px;
  }
  &:hover {
    border-color: var(--wv-cyan-text);
    color: var(--wv-cyan-text);
  }
}
.cp__perm--auto {
  color: var(--wv-warning);
  border-color: var(--wv-warning);
  &:hover {
    color: var(--wv-warning);
    border-color: var(--wv-warning);
  }
}
.cp__perm--bypass {
  color: var(--wv-warning);
  border-color: var(--wv-warning);
  background: var(--wv-warning-soft);
  &:hover {
    color: var(--wv-warning);
    border-color: var(--wv-warning);
  }
}
.cp__perm--think {
  color: var(--wv-cyan-text);
  border-color: var(--wv-accent-border);
  background: var(--wv-accent-soft);
}
.cp__perm-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
  .el-icon {
    font-size: 14px;
    flex: none;
  }
  b {
    flex: none;
    width: 58px;
    font-weight: 500;
    font-size: 12px;
    color: var(--wv-text-strong);
  }
  i {
    flex: 1;
    min-width: 0;
    font-style: normal;
    font-size: 11px;
    color: var(--wv-text-dim);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  &.is-active b {
    color: var(--wv-cyan-text);
  }
}
.cp__perm-tick {
  flex: none;
  color: var(--wv-success);
  font-size: 13px;
}
.cp__body {
  flex: 1;
  min-height: 0;
}
.cp__list {
  height: 100%;
  overflow: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.cp__empty {
  font-size: 12px;
  color: var(--wv-text-dim);
  margin: auto;
  text-align: center;
  line-height: 1.7;
}
.msg {
  display: flex;
  flex-direction: column;
  &--user {
    align-items: flex-end;
  }
  &--assistant {
    align-items: flex-start;
  }
}
.msg__bubble {
  max-width: 92%;
  font-size: 12px;
  line-height: 1.6;
  padding: 8px 11px;
  word-break: break-word;
  white-space: pre-wrap;
  &--user {
    background: var(--wv-accent-soft);
    border: 1px solid var(--wv-accent-border);
    border-radius: 12px 12px 4px 12px;
    color: var(--wv-cyan-text);
  }
  &--assistant {
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid var(--wv-border);
    border-radius: 12px 12px 12px 4px;
    color: var(--wv-text);
    white-space: normal;
  }
}
.msg__acts {
  display: flex;
  gap: 8px;
  margin-top: 5px;
  opacity: 0;
  transition: opacity 0.15s;
  .el-icon {
    font-size: 14px;
    color: var(--wv-text-dim);
    cursor: pointer;
    &:hover {
      color: var(--wv-cyan-text);
    }
  }
}
.msg:hover .msg__acts {
  opacity: 1;
}
.msg__imgs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}
.msg__img {
  width: 92px;
  height: 92px;
  border-radius: 8px;
  border: 1px solid var(--wv-border-soft);
  cursor: zoom-in;
  overflow: hidden;
}
.msg__txt {
  display: block;
}
.cp__attach {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
  flex: none;
}
.cp__attach-item {
  position: relative;
  width: 56px;
  height: 56px;
}
.cp__attach-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--wv-border-soft);
}
.cp__attach-x {
  position: absolute;
  top: -6px;
  right: -6px;
  width: 16px;
  height: 16px;
  line-height: 14px;
  text-align: center;
  font-size: 12px;
  border-radius: 50%;
  background: var(--wv-danger);
  color: #fff;
  cursor: pointer;
}
.cp__imgbtn {
  font-size: 16px;
  cursor: pointer;
  color: var(--wv-text-muted);
  &:hover {
    color: var(--wv-cyan-text);
  }
}
.cp__vl {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.5px;
  padding: 1px 5px;
  border-radius: 5px;
  color: var(--wv-purple-text);
  background: var(--wv-purple-soft);
  border: 1px solid var(--wv-purple-border);
  box-shadow: var(--wv-purple-glow);
  cursor: default;
  white-space: nowrap;
}
.tool {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-family: var(--wv-font-mono);
  color: var(--wv-text-muted);
  background: var(--wv-bg-deeper);
  border: 1px solid var(--wv-border-soft);
  border-radius: var(--wv-radius-sm);
  padding: 5px 9px;
  .el-icon {
    color: var(--wv-success);
  }
  &.bad .el-icon {
    color: var(--wv-danger);
  }
}
.errline {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--wv-danger);
  background: var(--wv-danger-soft);
  border: 1px solid rgba(255, 95, 87, 0.35);
  border-radius: var(--wv-radius-sm);
  padding: 6px 9px;
}
.errline__txt {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}
.errline__retry {
  flex: none;
  font-family: var(--wv-font);
  font-size: 11px;
  padding: 2px 9px;
  border-radius: var(--wv-radius-sm);
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: 0.85;
  &:hover {
    opacity: 1;
  }
  &:disabled {
    opacity: 0.4;
    cursor: default;
  }
}
/* 用户主动停止：中性灰，不报红 */
.errline--muted {
  color: var(--wv-text-muted);
  background: var(--wv-bg-deeper);
  border-color: var(--wv-border-soft);
}
.thinking {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--wv-text-dim);
}
.dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--wv-accent);
  animation: wv-pulse 1s infinite ease-in-out;
  &:nth-child(2) {
    animation-delay: 0.15s;
  }
  &:nth-child(3) {
    animation-delay: 0.3s;
  }
}
@keyframes wv-pulse {
  0%,
  100% {
    opacity: 0.3;
  }
  50% {
    opacity: 1;
  }
}
.cp__compose {
  height: 100%;
  padding: 10px;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}
.cp__box {
  position: relative;
  flex: 1;
  min-height: 0;
  background: var(--wv-bg-deeper);
  border: 1px solid var(--wv-border-soft);
  border-radius: var(--wv-radius);
  padding: 8px;
  display: flex;
  flex-direction: column;
}
.cp__input {
  flex: 1;
  min-height: 0;
  width: 100%;
  background: transparent;
  border: none;
  outline: none;
  resize: none;
  color: var(--wv-text);
  font-family: var(--wv-font);
  font-size: 12px;
  &::placeholder {
    color: var(--wv-text-dim);
  }
}
.cp__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  margin-top: 6px;
  color: var(--wv-text-muted);
  flex: none;
  > .el-icon {
    font-size: 16px;
    cursor: pointer;
    &:hover {
      color: var(--wv-cyan-text);
    }
  }
}
.cp__send {
  flex: none;
  color: #08121a;
  border-radius: 6px;
  padding: 3px;
  font-size: 15px;
  cursor: pointer;
  &:hover {
    color: #08121a;
  }
  &.is-disabled {
    opacity: 0.5;
  }
}
</style>

<style lang="less">
/* 权限模式下拉（teleport 到 body，需非 scoped）：收紧内边距，整体更窄 */
.cp-perm-pop .el-dropdown-menu__item {
  padding: 5px 10px;
  line-height: 1.4;
}
/* Agent 日志查看器（el-dialog teleport 到 body，需非 scoped） */
.cp-log-dialog .cp-log__pre {
  margin: 0;
  max-height: 58vh;
  overflow: auto;
  font-family: var(--wv-font-mono);
  font-size: 11px;
  line-height: 1.65;
  color: var(--wv-text);
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--wv-bg-deeper);
  border: 1px solid var(--wv-border-soft);
  border-radius: var(--wv-radius-sm);
  padding: 10px 12px;
}
/* 用量气泡（teleport 到 body）：聊天里只显示总 token，hover 这里展开输入/输出/花费 */
.cp-usage-pop {
  .cp-usage-card__title {
    font-size: 11px;
    color: var(--wv-text-dim);
    margin-bottom: 7px;
  }
  .cp-usage-card__row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    font-size: 12px;
    padding: 3px 0;
    color: var(--wv-text);
    span {
      color: var(--wv-text-muted);
    }
    b {
      font-family: var(--wv-font-mono);
      font-weight: 500;
    }
  }
  .cp-usage-card__sum {
    border-top: 1px solid var(--wv-border-soft);
    margin-top: 3px;
    padding-top: 5px;
  }
  .cp-usage-card__cost b {
    color: var(--wv-cyan-text);
  }
  .cp-usage-card__hint {
    font-size: 11px;
    color: var(--wv-text-dim);
    margin-top: 5px;
    line-height: 1.5;
  }
}
/* 模型下拉（teleport 到 body）：供应商为分组标题，模型为缩进可选项 —— 两级展示 */
.cp-model-pop {
  .el-dropdown-menu__item.cp-model-group.is-disabled {
    padding: 6px 12px 2px;
    font-size: 11px;
    font-weight: 600;
    color: var(--wv-text-dim);
    opacity: 1;
    cursor: default;
  }
  .el-dropdown-menu__item.cp-model-item {
    padding-left: 24px;
    font-size: 12px;
    &.is-active {
      color: var(--wv-cyan-text);
    }
  }
}
</style>
