// 聊天图片落盘：聊天 JSON（chats.json）只存引用 {id,name,mime}，图片字节单独存到
// userData/mca-chat-images/<id>。base64 只在「发送落盘」时跨进程一次，避免聊天库膨胀。

import { app } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'fs'
import { randomUUID } from 'node:crypto'

const dir = () => join(app.getPath('userData'), 'mca-chat-images')

function ensureDir() {
  const d = dir()
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}

// 写盘：images:[{name,dataUrl,mime}] -> refs:[{id,name,mime}]。非 data:image 的项跳过。
export function saveImages(images) {
  if (!Array.isArray(images) || !images.length) return []
  const d = ensureDir()
  const refs = []
  for (const im of images) {
    const m = /^data:(image\/[^;]+);base64,(.*)$/s.exec(String((im && im.dataUrl) || ''))
    if (!m) continue
    const id = randomUUID()
    try {
      writeFileSync(join(d, id), Buffer.from(m[2], 'base64'))
      refs.push({ id, name: String((im && im.name) || ''), mime: m[1] })
    } catch {
      /* 单张失败跳过 */
    }
  }
  return refs
}

// 读回 dataUrl（chat.get 内联用）。缺失返回 null。
export function readImageDataUrl(ref) {
  if (!ref || !ref.id) return null
  const p = join(dir(), ref.id)
  try {
    if (!existsSync(p)) return null
    return `data:${ref.mime || 'image/png'};base64,` + readFileSync(p).toString('base64')
  } catch {
    return null
  }
}

// 删除若干图片文件（会话删除时清理孤儿图）。
export function removeImages(refs) {
  for (const r of refs || []) {
    if (r && r.id) {
      try {
        rmSync(join(dir(), r.id), { force: true })
      } catch {
        /* ignore */
      }
    }
  }
}
