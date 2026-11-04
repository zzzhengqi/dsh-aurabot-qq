// fork 内置模块：桌宠联动（id='petlink'，默认关）。
//
// 她在 QQ 里回你的话，同步让 dsh-pet 桌宠（https://github.com/PC2005-cloud/dsh-pet）在桌面上说出来。
// 不调模型、不多花钱：只把已经生成好的回复搬过去。
//
// 走 dsh-pet 公开的 HTTP 接口（挂在 DSH 自己的 Web 服务上，前缀 /dsh-pet-7340）：
//   1. POST /lock?pet=<id>                → 拿占用锁（第三方投喂必须持锁）
//   2. POST /broadcast?pet=<id>&lock=<id> → 把文字写进气泡
//   3. 气泡显示完 POST /lock/release      → 还锁，桌宠恢复自己的动作
// 没装 dsh-pet、桌宠没开、端口拿不到：静默跳过，只记 debug 日志，不影响 QQ 回复。
//
// 和 Aurabot 自带的「桌宠」模块（pet）互不相干：那是另一个桌宠客户端；这里接的是单独安装的 dsh-pet 插件。

const ROUTE = '/dsh-pet-7340'

/** 只看 dsh-pet 那边的结果，失败不抛（桌宠是锦上添花，不能拖累聊天）。 */
async function call(base, path, body, timeoutMs = 4000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(base + ROUTE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: ctrl.signal,
    })
    return await res.json().catch(() => ({ ok: false, reason: 'bad-json' }))
  } catch (error) {
    return { ok: false, reason: 'unreachable', message: error?.message }
  } finally {
    clearTimeout(timer)
  }
}

/** 气泡里放不下长篇：按句号截到 maxChars 以内。 */
export function bubbleText(text, maxChars) {
  const t = String(text || '').replace(/\[[^\]]{0,20}\]/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  if (t.length <= maxChars) return t
  const cut = t.slice(0, maxChars)
  const end = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('~'))
  return (end > maxChars * 0.4 ? cut.slice(0, end + 1) : cut) + (end > maxChars * 0.4 ? '' : '…')
}

export default {
  id: 'petlink',
  name: '桌宠联动',
  version: '1.0.0',
  api: 1,
  description: '她在 QQ 里回你的话，同步让 dsh-pet 桌宠在桌面上说出来（需要另外安装 dsh-pet 插件）。默认关；不调模型，不额外花钱。',
  tab: 'pet',
  defaults: {
    enabled: false,     // 默认关：由用户自己决定
    petId: 'main',      // dsh-pet 里桌宠的 id（默认那只叫 main）
    scope: 'owner',     // owner = 只同步主人私聊 / all = 所有私聊和群
    durationSec: 12,    // 气泡显示几秒
    maxChars: 60,       // 气泡最多几个字
    anim: true,         // 说话时播一次说话动画
  },
  settings: [
    { key: 'enabled', label: '启用桌宠联动', type: 'boolean', hint: '需要先安装 dsh-pet 插件' },
    { key: 'petId', label: '桌宠 id', type: 'string', hint: 'dsh-pet 里的宠物 id，默认 main' },
    { key: 'durationSec', label: '气泡显示秒数', type: 'number', min: 3, max: 60 },
  ],

  setup(api) {
    const queue = []
    let running = false

    function baseUrl() {
      let port = Number(api.dsh?.webServer?.port)
      if (!Number.isInteger(port) || port <= 0) {
        try { port = Number(new URL(String(process.env.DSH_WEB_URL || '')).port) } catch { port = 0 }
      }
      return Number.isInteger(port) && port > 0 && port < 65536 ? `http://127.0.0.1:${port}` : ''
    }

    async function show(text) {
      const s = api.settings()
      const base = baseUrl()
      if (!base) { api.log.debug('桌宠联动：拿不到 DSH 端口，跳过'); return }
      const pet = encodeURIComponent(String(s.petId || 'main'))
      const lock = await call(base, `/lock?pet=${pet}`, {})
      if (!lock || !lock.lockId) { api.log.debug('桌宠联动：没拿到占用锁', lock?.reason || ''); return }
      const ms = Math.min(60, Math.max(3, Number(s.durationSec) || 12)) * 1000
      const r = await call(base, `/broadcast?pet=${pet}&lock=${encodeURIComponent(lock.lockId)}`, { text: bubbleText(text, Math.max(10, Number(s.maxChars) || 60)), duration: ms, anim: s.anim !== false })
      if (!r?.ok) api.log.debug('桌宠联动：气泡没写进去', r?.reason || '')
      await new Promise((resolve) => setTimeout(resolve, ms))
      await call(base, `/lock/release?pet=${pet}`, { lockId: lock.lockId })
    }

    async function drain() {
      if (running) return
      running = true
      try {
        while (queue.length) await show(queue.shift())
      } finally {
        running = false
      }
    }

    api.on('activity', (a) => {
      const s = api.settings()
      // 'out' 事件形如 { kind: 'out', chatId, reply, userText }（见 src/chat/hub.js deliver）
      if (!s.enabled || !a || a.kind !== 'out' || !a.reply) return
      const ownerChat = `private:${api.config().ownerQQ}`
      if (s.scope !== 'all' && a.chatId !== ownerChat) return
      if (queue.length >= 3) queue.shift() // 只留最近几句，别越积越多
      queue.push(a.reply)
      drain().catch((error) => api.log.debug('桌宠联动出错：', error.message))
    })
  },
}
