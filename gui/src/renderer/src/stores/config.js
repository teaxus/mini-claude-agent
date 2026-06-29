import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

const bridge = globalThis.mca

export const useConfigStore = defineStore('config', () => {
  const theme = ref('ai-box')
  // LLM 供应商 / 模型：一个供应商下挂多个模型，当前选择由 (activeProviderId, activeModelId) 两级决定。
  const providers = ref([])
  const activeProviderId = ref(null)
  const activeModelId = ref(null)
  const permissionMode = ref('ask') // ask | acceptEdits | auto | bypass | plan（本项目仅存值，无权限系统）
  const reasoningEffort = ref('default') // default | low | medium | high（推理模型的思考等级，仅存值）

  const activeProvider = computed(
    () => providers.value.find((p) => p.id === activeProviderId.value) || providers.value[0] || null
  )
  const activeModel = computed(() => {
    const p = activeProvider.value
    if (!p) return null
    return (p.models || []).find((m) => m.id === activeModelId.value) || (p.models || [])[0] || null
  })
  // 扁平视图：供成本估算 / 展示用（baseUrl/apiKey/model + 单价 + 视觉能力）。
  const activeLlm = computed(() => {
    const p = activeProvider.value
    const m = activeModel.value
    if (!p || !m) return null
    // 视觉能力：原生（m.vision）或绑定了 VL 委托（m.visionRef），供徽标 / 发图判断。
    const nativeVision = !!m.vision
    let visionDelegate = null
    if (!nativeVision && m.visionRef && m.visionRef.providerId && m.visionRef.modelId) {
      const dp = providers.value.find((x) => x.id === m.visionRef.providerId)
      const dm = dp && (dp.models || []).find((x) => x.id === m.visionRef.modelId)
      if (dp && dm && dm.model) visionDelegate = { name: dp.name, model: dm.model }
    }
    return {
      name: p.name,
      provider: p.provider,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      model: m.model,
      priceIn: m.priceIn,
      priceOut: m.priceOut,
      currency: p.currency || '¥', // 货币按供应商
      nativeVision,
      visionDelegate,
      vision: nativeVision || !!visionDelegate
    }
  })
  const llmConfigured = computed(() => Boolean(activeLlm.value && activeLlm.value.apiKey && activeLlm.value.model))

  function applyTheme() {
    document.documentElement.dataset.theme = theme.value
  }

  async function load() {
    applyTheme()
    if (!bridge) return
    const all = await bridge.config.getAll()
    if (all.theme) theme.value = all.theme
    if (all.permissionMode) permissionMode.value = all.permissionMode
    if (all.reasoningEffort) reasoningEffort.value = all.reasoningEffort
    const r = await bridge.llm.getAll()
    providers.value = r.providers || []
    activeProviderId.value = r.activeProviderId
    activeModelId.value = r.activeModelId
    applyTheme()
  }

  async function setTheme(next) {
    theme.value = next
    applyTheme()
    if (bridge) await bridge.config.set('theme', next)
  }

  async function saveProviders(list, providerId, modelId) {
    const plain = JSON.parse(JSON.stringify(list))
    providers.value = plain
    if (providerId !== undefined) activeProviderId.value = providerId
    if (modelId !== undefined) activeModelId.value = modelId
    if (bridge) {
      const r = await bridge.llm.save(plain, activeProviderId.value, activeModelId.value)
      providers.value = r.providers
      activeProviderId.value = r.activeProviderId
      activeModelId.value = r.activeModelId
    }
  }

  // 切换当前「供应商 + 模型」（聊天框两级选择）。
  async function setActive(providerId, modelId) {
    if (providerId !== undefined) activeProviderId.value = providerId
    if (modelId !== undefined) activeModelId.value = modelId
    if (bridge) await bridge.llm.setActive(activeProviderId.value, activeModelId.value)
  }

  async function setPermissionMode(next) {
    permissionMode.value = next
    if (bridge) await bridge.config.set('permissionMode', next)
  }

  async function setReasoningEffort(next) {
    reasoningEffort.value = next
    if (bridge) await bridge.config.set('reasoningEffort', next)
  }

  return {
    theme,
    providers,
    activeProviderId,
    activeModelId,
    activeProvider,
    activeModel,
    activeLlm,
    llmConfigured,
    permissionMode,
    reasoningEffort,
    load,
    setTheme,
    saveProviders,
    setActive,
    setPermissionMode,
    setReasoningEffort,
    applyTheme
  }
})
