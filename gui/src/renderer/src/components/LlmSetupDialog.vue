<template>
  <el-dialog
    :model-value="modelValue"
    title="配置 LLM"
    width="760px"
    align-center
    class="settings-dialog"
    :close-on-click-modal="false"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <p class="hint">
      按供应商配置（Base URL + API Key），一个供应商下可挂多个模型，各自填单价。聊天框按「供应商 / 模型」两级选择当前使用项。
      <br />
      本项目模型适配器仅支持 Anthropic Messages 协议，推荐使用 <code>anthropic</code> 供应商；其它供应商可留在列表里，但需另写适配器才能调用。
    </p>
    <div class="llm">
      <div class="llm__list">
        <div
          v-for="(c, i) in list"
          :key="c.id"
          class="llm__item"
          :class="{ on: i === sel }"
          @click="sel = i"
        >
          <div class="llm__item-main">
            <span class="llm__item-name">{{ c.name || '未命名' }}</span>
            <span class="llm__item-prov">{{ providerLabel(c.provider) }} · {{ (c.models || []).length }} 个模型</span>
          </div>
          <span v-if="c.id === activeProviderId" class="llm__badge">当前</span>
        </div>
        <div class="llm__add" @click="addProvider"><el-icon><Plus /></el-icon> 新增供应商</div>
      </div>
      <div v-if="cur" class="llm__form">
        <el-form label-position="top">
          <el-form-item label="名称"><el-input v-model="cur.name" /></el-form-item>
          <el-form-item label="供应商">
            <el-select v-model="cur.provider" filterable style="width: 100%" @change="onProvider">
              <el-option v-for="p in providers" :key="p.value" :label="p.label" :value="p.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="Base URL"><el-input v-model="cur.baseUrl" /></el-form-item>
          <el-form-item label="API Key">
            <el-input v-model="cur.apiKey" type="password" show-password placeholder="sk-..." />
          </el-form-item>
          <el-form-item label="计价货币（仅用于花费估算的显示符号）">
            <el-select
              v-model="cur.currency"
              filterable
              allow-create
              default-first-option
              placeholder="选择或输入，如 ¥ / $"
              style="width: 220px"
            >
              <el-option label="¥ 人民币" value="¥" />
              <el-option label="$ 美元" value="$" />
              <el-option label="€ 欧元" value="€" />
            </el-select>
          </el-form-item>
        </el-form>

        <div class="mdl-head">
          <div class="mdl-head__top">
            <span>模型 · 计费单价</span>
            <el-button
              size="small"
              :loading="modelFetch[cur.id]?.state === 'loading'"
              @click="fetchModels(cur)"
            >获取模型列表</el-button>
            <span v-if="modelFetch[cur.id]?.state === 'ok'" class="mdl-head__ok"
              >✓ 已拉取 {{ (fetchedModels[cur.id] || []).length }} 个模型</span
            >
            <span v-else-if="modelFetch[cur.id]?.state === 'err'" class="mdl-head__err"
              >✗ {{ modelFetch[cur.id].error }}</span
            >
          </div>
          <span class="mdl-head__hint">从下拉里选模型（点「获取模型列表」可拉取该供应商真实可用的模型，避免手填出错；列表里没有也可直接输入）。价格按「每百万（1M）tokens」计：分别填输入（prompt）与输出（completion）单价，留空则不估算花费。</span>
        </div>
        <div v-for="m in cur.models" :key="m.id" class="mdl" :class="{ on: isActiveModel(cur, m) }">
          <div class="mdl__row">
            <el-autocomplete
              v-model="m.model"
              :fetch-suggestions="(q, cb) => cb(modelSuggestions(cur, q))"
              :placeholder="modelHint"
              class="mdl__name"
              clearable
            />
            <el-button
              size="small"
              :type="isActiveModel(cur, m) ? 'primary' : 'default'"
              plain
              @click="setCurrent(cur, m)"
            >{{ isActiveModel(cur, m) ? '✓ 当前' : '设为当前' }}</el-button>
            <el-button
              size="small"
              :loading="modelTest[m.id]?.state === 'testing'"
              title="发一次最小请求,验证这套 base/key/模型能否真正工作"
              @click="testModel(cur, m)"
            >测试</el-button>
            <el-icon class="del" title="删除模型" @click="removeModel(cur, m)"><Delete /></el-icon>
          </div>
          <div v-if="modelTest[m.id]" class="mdl-test" :class="modelTest[m.id].state">
            <template v-if="modelTest[m.id].state === 'testing'">测试中…</template>
            <template v-else-if="modelTest[m.id].state === 'ok'"
              >✓ 可用 · 工具调用:{{ modelTest[m.id].toolSupport ? '支持' : '不支持(只能聊天)'
              }}<span v-if="modelTest[m.id].reply"> · 回复：{{ modelTest[m.id].reply }}</span
              ><span v-if="modelTest[m.id].vision">
                · 视觉:{{ modelTest[m.id].vision.supported ? '支持' : '不支持'
                }}<i v-if="modelTest[m.id].vision.error" class="vis-note"> 探测失败：{{ modelTest[m.id].vision.error }}</i
                ><i v-else-if="modelTest[m.id].vision.sample" class="vis-note"> （答：{{ modelTest[m.id].vision.sample }}）</i></span
              ><span v-if="modelTest[m.id].delegate">{{ delegateSummary(modelTest[m.id].delegate) }}</span></template
            >
            <template v-else>✗ {{ modelTest[m.id].error }}</template>
          </div>
          <div class="mdl-vision">
            <template v-if="m.vision">
              <span class="vtag on">VL ✓</span>
              <span class="vtag-hint">该模型可直接读图（测试已确认）</span>
            </template>
            <template v-else>
              <span class="vtag muted">无 VL</span>
              <el-select
                :model-value="refValue(m)"
                size="small"
                clearable
                placeholder="绑定视觉模型（聚合，可选）"
                class="vsel"
                @update:model-value="(v) => setVisionRef(m, v)"
              >
                <el-option v-for="c in visionCandidates(m)" :key="c.value" :label="c.label" :value="c.value" />
              </el-select>
              <span v-if="refLabel(m)" class="vtag vl">→ VL：{{ refLabel(m) }}</span>
            </template>
          </div>
          <div class="price-row">
            <el-input v-model="m.priceIn" placeholder="每百万 token">
              <template #prepend>输入</template>
              <template #append>{{ cur.currency || '¥' }}/1M</template>
            </el-input>
            <el-input v-model="m.priceOut" placeholder="每百万 token">
              <template #prepend>输出</template>
              <template #append>{{ cur.currency || '¥' }}/1M</template>
            </el-input>
          </div>
        </div>
        <div class="add-line" @click="addModel(cur)"><el-icon><Plus /></el-icon> 新增模型</div>

        <div class="row-acts">
          <el-button type="danger" plain :disabled="list.length <= 1" @click="removeProvider">删除供应商</el-button>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button @click="$emit('update:modelValue', false)">关闭</el-button>
      <el-button type="primary" @click="saveAll">保存</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useConfigStore } from '../stores/config'

const props = defineProps({ modelValue: Boolean, project: { type: String, default: '' } })
const emit = defineEmits(['update:modelValue'])
const cfg = useConfigStore()
const bridge = globalThis.mca

const providers = [
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'moonshot', label: 'Moonshot (Kimi)' },
  { value: 'zhipu', label: '智谱 GLM' },
  { value: 'qwen', label: '通义千问' },
  { value: 'custom', label: '自定义 (OpenAI 兼容)' }
]
const DEFAULTS = {
  anthropic: { baseUrl: 'https://api.anthropic.com', model: 'claude-opus-4-8' },
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-opus-4-8' },
  moonshot: { baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-32k' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4' },
  qwen: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-max' },
  custom: { baseUrl: '', model: '' }
}
// 所有供应商的默认 Base URL / 模型名集合 —— 用于判断字段「仍是某默认值（未被用户自定义）」。
const DEFAULT_BASES = new Set(Object.values(DEFAULTS).map((d) => d.baseUrl).filter(Boolean))
const DEFAULT_MODELS = new Set(Object.values(DEFAULTS).map((d) => d.model).filter(Boolean))
const providerLabel = (v) => (providers.find((p) => p.value === v) || {}).label || v || '—'

const list = ref([]) // 供应商列表
const sel = ref(0)
const activeProviderId = ref(null)
const activeModelId = ref(null)
const fetchedModels = ref({}) // providerId -> string[]（从供应商接口拉到的可用模型）
const modelFetch = ref({}) // providerId -> { state:'loading'|'ok'|'err', error? }
const modelTest = ref({}) // modelId -> { state:'testing'|'ok'|'err', reply?, error? }

const cur = computed(() => list.value[sel.value] || null)
const modelHint = computed(() => (cur.value && DEFAULTS[cur.value.provider]?.model) || 'model-name')

// 模型下拉选项：已拉取的 ∪ 该供应商已填的模型 ∪ 默认模型（去重）。allow-create 仍可手动输入。
function modelOptions(p) {
  const set = new Set(fetchedModels.value[p.id] || [])
  ;(p.models || []).forEach((m) => m.model && set.add(m.model))
  const d = DEFAULTS[p.provider]?.model
  if (d) set.add(d)
  return [...set]
}
// el-autocomplete 的建议项:已知模型(拉取 ∪ 已填 ∪ 默认)按输入过滤。
// 用 autocomplete 而非 el-select(allow-create),因为后者需手动回车才提交,
// 「打了字直接点保存」会丢值;autocomplete 的 v-model 跟输入实时同步,不丢。
function modelSuggestions(p, q) {
  const k = (q || '').toLowerCase()
  return modelOptions(p)
    .filter((opt) => !k || opt.toLowerCase().includes(k))
    .map((value) => ({ value }))
}
async function fetchModels(p) {
  if (!bridge) return
  modelFetch.value = { ...modelFetch.value, [p.id]: { state: 'loading' } }
  try {
    // 主进程当前可能返回 { ok:false, error:'未实现' } —— 按钮要能容错，不报错只提示。
    const r = await bridge.llm.listModels({ baseUrl: p.baseUrl, apiKey: p.apiKey, provider: p.provider })
    if (r && r.ok) {
      fetchedModels.value = { ...fetchedModels.value, [p.id]: r.models || [] }
      modelFetch.value = { ...modelFetch.value, [p.id]: { state: 'ok' } }
    } else {
      modelFetch.value = { ...modelFetch.value, [p.id]: { state: 'err', error: (r && r.error) || '拉取失败' } }
    }
  } catch (e) {
    modelFetch.value = { ...modelFetch.value, [p.id]: { state: 'err', error: e.message } }
  }
}

// 测试某个模型:发一次最小请求(走 agent 同款适配器),验证 base/key/模型是否真能用。
// 顺带探测视觉能力（未绑定委托时自动写入 m.vision）；若已绑定 VL 委托则「主+委托」一体联测。
async function testModel(p, m) {
  if (!bridge) return
  const model = (m.model || '').trim()
  if (!model) {
    modelTest.value = { ...modelTest.value, [m.id]: { state: 'err', error: '请先选择 / 填写模型' } }
    return
  }
  if (!p.apiKey) {
    modelTest.value = { ...modelTest.value, [m.id]: { state: 'err', error: '请先填写 API Key' } }
    return
  }
  const hasDelegate = !m.vision && m.visionRef && m.visionRef.providerId && m.visionRef.modelId
  modelTest.value = { ...modelTest.value, [m.id]: { state: 'testing' } }
  try {
    // 主模型：未绑定委托时顺带探测自身视觉；已绑定则按纯文本主模型测。
    const main = await bridge.llm.test({
      provider: p.provider,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      model,
      probeVision: !hasDelegate
    })
    if (!(main && main.ok)) {
      modelTest.value = { ...modelTest.value, [m.id]: { state: 'err', error: (main && main.error) || '测试失败' } }
      return
    }
    // 自动标记原生视觉（测试即写入，省去手动勾选）。
    if (!hasDelegate && main.vision) m.vision = !!main.vision.supported
    const entry = { state: 'ok', reply: main.reply || '', toolSupport: !!main.toolSupport }
    if (main.vision) entry.vision = main.vision
    // 已绑定委托：联测委托视觉（聚合一体测试）。
    if (hasDelegate) {
      const dp = list.value.find((x) => x.id === m.visionRef.providerId)
      const dm = dp && (dp.models || []).find((x) => x.id === m.visionRef.modelId)
      if (dp && dm && (dm.model || '').trim()) {
        const d = await bridge.llm.test({
          provider: dp.provider,
          baseUrl: dp.baseUrl,
          apiKey: dp.apiKey,
          model: dm.model,
          probeVision: true
        })
        entry.delegate =
          d && d.ok
            ? { model: dm.model, ok: true, supported: !!(d.vision && d.vision.supported) }
            : { model: dm.model, ok: false, error: (d && d.error) || '测试失败' }
      } else {
        entry.delegate = { ok: false, error: '绑定的视觉模型未找到' }
      }
    }
    modelTest.value = { ...modelTest.value, [m.id]: entry }
  } catch (e) {
    modelTest.value = { ...modelTest.value, [m.id]: { state: 'err', error: e.message } }
  }
}

// 跨供应商收集「具备视觉能力」的模型，供「绑定视觉模型」下拉。排除当前模型自身。
function visionCandidates(self) {
  const out = []
  for (const p of list.value) {
    for (const m of p.models || []) {
      if (m === self) continue
      if (m.vision && (m.model || '').trim()) {
        out.push({ value: `${p.id}/${m.id}`, label: `${p.name || providerLabel(p.provider)} / ${m.model}` })
      }
    }
  }
  return out
}
function refValue(m) {
  return m.visionRef && m.visionRef.providerId && m.visionRef.modelId
    ? `${m.visionRef.providerId}/${m.visionRef.modelId}`
    : ''
}
function setVisionRef(m, v) {
  if (!v) {
    m.visionRef = null
    return
  }
  const [providerId, modelId] = String(v).split('/')
  m.visionRef = { providerId, modelId }
}
function refLabel(m) {
  if (!m.visionRef) return ''
  const dp = list.value.find((p) => p.id === m.visionRef.providerId)
  const dm = dp && (dp.models || []).find((x) => x.id === m.visionRef.modelId)
  return dm ? `${dp.name || providerLabel(dp.provider)} / ${dm.model}` : ''
}
function delegateSummary(d) {
  if (!d) return ''
  if (!d.ok) return ` · 委托 ${d.model || ''} 测试失败：${d.error || ''}`
  return d.supported ? ` · 委托 ${d.model} 视觉✓ → 聚合就绪` : ` · 委托 ${d.model} 视觉✗`
}

function newId(prefix) {
  return globalThis.crypto?.randomUUID ? crypto.randomUUID() : prefix + '-' + Date.now()
}
function blankModel(name) {
  // vision: 是否原生支持图片（测试时自动探测写入）；visionRef: 绑定的 VL 委托 {providerId, modelId}
  return { id: newId('mdl'), model: name || '', priceIn: '', priceOut: '', vision: false, visionRef: null }
}
// 默认新建供应商 = Anthropic（本项目适配器仅支持 Anthropic 协议）。
function blankProvider() {
  return {
    id: newId('prov'),
    name: 'Anthropic',
    provider: 'anthropic',
    baseUrl: DEFAULTS.anthropic.baseUrl,
    apiKey: '',
    currency: '¥', // 计价货币属于供应商（整账户同一币种），不再逐模型设置
    models: [blankModel(DEFAULTS.anthropic.model)]
  }
}
function addProvider() {
  list.value.push(blankProvider())
  sel.value = list.value.length - 1
}
function removeProvider() {
  if (list.value.length <= 1) return
  const id = cur.value.id
  list.value.splice(sel.value, 1)
  if (sel.value >= list.value.length) sel.value = list.value.length - 1
  if (activeProviderId.value === id) {
    activeProviderId.value = list.value[0]?.id || null
    activeModelId.value = list.value[0]?.models?.[0]?.id || null
  }
}
function addModel(p) {
  if (!p.models) p.models = []
  p.models.push(blankModel(p.models.length ? '' : DEFAULTS[p.provider]?.model || ''))
}
function removeModel(p, m) {
  p.models = (p.models || []).filter((x) => x !== m)
  // 删掉的恰是当前模型 → 回退到该供应商剩余的第一个
  if (activeProviderId.value === p.id && activeModelId.value === m.id) {
    activeModelId.value = p.models[0]?.id || null
  }
}
function isActiveModel(p, m) {
  return p.id === activeProviderId.value && m.id === activeModelId.value
}
function setCurrent(p, m) {
  activeProviderId.value = p.id
  activeModelId.value = m.id
}
function onProvider(v) {
  const d = DEFAULTS[v]
  if (!d || !cur.value) return
  // Base URL / 名称：为空或仍是某默认值（即未被用户改过）才跟着切换，避免覆盖用户自定义。
  if (!cur.value.baseUrl || DEFAULT_BASES.has(cur.value.baseUrl)) cur.value.baseUrl = d.baseUrl
  if (!cur.value.name || providers.some((p) => p.label === cur.value.name)) cur.value.name = providerLabel(v)
  // 模型：无模型时填默认；仅当只有一个且其名为空/仍是某默认模型名时跟随切换（多模型不动）。
  const models = cur.value.models || (cur.value.models = [])
  if (!models.length) models.push(blankModel(d.model))
  else if (models.length === 1 && (!models[0].model || DEFAULT_MODELS.has(models[0].model))) models[0].model = d.model
}

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) return
    list.value = cfg.providers.length ? JSON.parse(JSON.stringify(cfg.providers)) : [blankProvider()]
    activeProviderId.value = cfg.activeProviderId || list.value[0].id
    const activeProv = list.value.find((x) => x.id === activeProviderId.value) || list.value[0]
    activeModelId.value = cfg.activeModelId || activeProv?.models?.[0]?.id || null
    sel.value = Math.max(
      0,
      list.value.findIndex((x) => x.id === activeProviderId.value)
    )
  },
  { immediate: true }
)

async function saveAll() {
  // 丢弃空模型行；保留供应商本身（允许暂未填模型）。
  const clean = JSON.parse(JSON.stringify(list.value)).map((p) => ({
    ...p,
    models: (p.models || []).filter((m) => (m.model || '').trim())
  }))

  // 提示：填了 Key 却一个模型都没有的供应商（保存后用不了），通常是模型名没填好。
  const emptyKeyed = clean.filter((p) => (p.apiKey || '').trim() && !(p.models || []).length)
  if (emptyKeyed.length) {
    try {
      await ElMessageBox.confirm(
        `这些供应商填了 API Key 但没有可用模型（保存后无法使用）：${emptyKeyed
          .map((p) => p.name || '未命名')
          .join('、')}。\n通常是模型名没填（直接输入模型名即可，无需回车）。仍要保存吗？`,
        '有供应商没有模型',
        { confirmButtonText: '仍要保存', cancelButtonText: '返回填写', type: 'warning' }
      )
    } catch {
      return // 用户选「返回填写」
    }
  }

  // 当前选择须落在「已填 apiKey + 有可用模型」的供应商/模型上，否则自动改选第一个可用项。
  const activeProv = clean.find((p) => p.id === activeProviderId.value)
  const activeOk = activeProv && activeProv.apiKey && activeProv.models.find((m) => m.id === activeModelId.value)
  if (!activeOk) {
    const firstOk = clean.find((p) => p.apiKey && p.models.length)
    if (firstOk) {
      activeProviderId.value = firstOk.id
      activeModelId.value = firstOk.models[0].id
    }
  }
  await cfg.saveProviders(clean, activeProviderId.value, activeModelId.value)
  ElMessage.success('已保存')
  emit('update:modelValue', false)
}
</script>

<style scoped lang="less">
.hint {
  font-size: 13px;
  color: var(--wv-text-muted);
  margin: 0 0 14px;
  line-height: 1.6;
  code {
    font-family: var(--wv-font-mono);
    font-size: 12px;
    color: var(--wv-cyan-text);
  }
}
.llm {
  display: flex;
  gap: 16px;
  min-height: 320px;
}
.llm__list {
  flex: 0 0 190px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-right: 1px solid var(--wv-border-soft);
  padding-right: 12px;
}
.llm__item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--wv-radius-sm);
  border: 1px solid transparent;
  cursor: pointer;
  &:hover {
    background: var(--wv-surface-2);
  }
  &.on {
    background: var(--wv-accent-soft);
    border-color: var(--wv-accent-border);
  }
}
.llm__item-main {
  flex: 1;
  min-width: 0;
}
.llm__item-name {
  display: block;
  font-size: 13px;
  color: var(--wv-text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.llm__item-prov {
  font-size: 11px;
  color: var(--wv-text-dim);
}
.llm__badge {
  font-size: 10px;
  color: var(--wv-success);
  background: rgba(62, 224, 143, 0.12);
  border: 1px solid rgba(62, 224, 143, 0.3);
  padding: 1px 6px;
  border-radius: 5px;
}
.llm__add,
.add-line {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--wv-cyan-text);
  cursor: pointer;
  padding: 8px 4px;
}
.llm__form {
  flex: 1;
  min-width: 0;
}
.row-acts {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
}
.price-row {
  display: flex;
  gap: 8px;
  width: 100%;
  .el-input {
    flex: 1;
    min-width: 0;
  }
}
.mdl-head {
  font-size: 12px;
  color: var(--wv-text-strong);
  margin: 4px 0 8px;
}
.mdl-head__top {
  display: flex;
  align-items: center;
  gap: 10px;
}
.mdl-head__ok {
  font-size: 11px;
  color: var(--wv-success);
}
.mdl-head__err {
  font-size: 11px;
  color: var(--wv-danger);
  word-break: break-all;
}
.mdl-head__hint {
  display: block;
  margin-top: 5px;
  font-size: 11px;
  font-weight: 400;
  color: var(--wv-text-dim);
  line-height: 1.5;
}
.mdl {
  border: 1px solid var(--wv-border-soft);
  border-radius: var(--wv-radius-sm);
  padding: 10px;
  margin-bottom: 8px;
  &.on {
    border-color: var(--wv-accent-border);
    background: var(--wv-accent-soft);
  }
}
.mdl__row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  .del {
    cursor: pointer;
    color: var(--wv-text-dim);
    flex: none;
    &:hover {
      color: var(--wv-danger);
    }
  }
}
.mdl__name {
  flex: 1;
  min-width: 0;
}
.mdl-test {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.5;
  word-break: break-all;
  &.testing {
    color: var(--wv-text-muted);
  }
  &.ok {
    color: var(--wv-success);
  }
  &.err {
    color: var(--wv-danger);
  }
}
.mdl-vision {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 2px 0 8px;
}
.vtag {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 5px;
  /* VL（视觉能力）= 紫色身份，区别于通用青色 UI 与「成功」绿。 */
  &.on {
    color: var(--wv-purple-text);
    background: var(--wv-purple-soft);
    border: 1px solid var(--wv-purple-border);
    font-weight: 600;
    letter-spacing: 0.3px;
    box-shadow: var(--wv-purple-glow);
  }
  &.muted {
    color: var(--wv-text-dim);
    border: 1px solid var(--wv-border-soft);
  }
  &.vl {
    color: var(--wv-purple-text);
    background: var(--wv-purple-soft);
    border: 1px solid var(--wv-purple-border);
  }
}
.vtag-hint {
  font-size: 11px;
  color: var(--wv-text-dim);
}
.vis-note {
  font-style: normal;
  color: var(--wv-text-dim);
}
.vsel {
  width: 240px;
}
</style>

<style lang="less">
/* 设置弹窗（el-dialog teleport 到 body，需非 scoped）：限制内容高度并滚动，
   否则模型很多时弹窗过高，align-center 会把标题栏（含右上角「×」）顶出屏幕导致无法关闭。 */
.settings-dialog {
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  .el-dialog__body {
    overflow: auto;
    flex: 1;
    min-height: 0;
  }
}
</style>
