// 极简模块级总线：让其它视图把一条指令投递给 ChatPanel。
// 每个渲染进程（窗口）仅一个 ChatPanel 实例订阅，互不干扰。
const listeners = new Set()

export const chatBus = {
  // 投递一条待发送指令；options.send=true 表示直接发送（默认 true），false 仅填入输入框。
  submit(text, options = {}) {
    const payload = { text, send: options.send !== false }
    listeners.forEach((fn) => fn(payload))
  },
  on(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
}
