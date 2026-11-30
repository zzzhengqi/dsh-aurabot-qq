// fork 内置模块：桌宠联动（id='petlink'，默认关）。
//
// 她在 QQ 里回你的话，同步让 dsh-pet 桌宠（https://github.com/PC2005-cloud/dsh-pet）在桌面上说出来。
// 不调模型、不多花钱：只把已经生成好的回复搬过去。
//
// 走 dsh-pet 公开的 HTTP 接口（前缀 /dsh-pet-7340）：
//   1. POST /lock?pet=<id>&surface=any                     → 拿占用锁（第三方投喂必须持锁）
//   2. POST /broadcast?pet=<id>&lock=<id>&surface=...      → 把文字写进气泡（可选 voice=always 念出来）
//   3. 气泡显示完 POST /lock/release?pet=<id>              → 还锁，桌宠恢复自己的动作
//
// 目标地址支持两种模式：
//   - petBaseUrl 留空：走本机 http://127.0.0.1:<本机 DSH 端口>（与原逻辑完全一致）
//   - petBaseUrl 填写：走另一台电脑上的桌宠（推荐仅通过 Tailscale 100.x.x.x 内网直连，切勿暴露公网）
// 没装 dsh-pet、桌宠没开、地址格式错、远程连不上：一律静默跳过，只记 debug 日志，绝不影响 QQ 回复。
//
// 和 Aurabot 自带的「桌宠」模块（pet）互不相干：那是另一个桌宠客户端；这里接的是单独安装的 dsh-pet 插件。

export const ROUTE = '/dsh-pet-7340'
export const TOKEN_HEADER = 'x-petlink-token'

/**
 * 解析桌宠目标地址：
 * - petBaseUrl 留空：完全沿用原有本机逻辑（api.dsh.webServer.port → process.env.DSH_WEB_URL）
 * - petBaseUrl 非空：校验 http(s) URL，剥除尾部斜杠及误粘的 /dsh-pet-7340 前缀
 *
 * @param {object} [settings]
 * @param {object} [dsh]
 * @param {object} [env]
 * @returns {{ ok: true, mode: 'local'|'remote', base: string } | { ok: false, mode: 'local'|'remote', reason: string, detail: string }}
 */
export function resolvePetBaseUrl(settings = {}, dsh = undefined, env = process.env) {
  const raw = String(settings?.petBaseUrl || '').trim()
  if (raw) {
    if (!/^https?:\/\//i.test(raw)) {
      return {
        ok: false,
        mode: 'remote',
        reason: 'invalid-url',
        detail: `地址格式不对（${raw}）：请以 http:// 开头，例如 http://100.x.x.x:7340`,
      }
    }
    let u
    try {
      u = new URL(raw)
    } catch {
      return {
        ok: false,
        mode: 'remote',
        reason: 'invalid-url',
        detail: `地址格式不对（${raw}）：无法解析，请填形如 http://100.x.x.x:7340 的地址`,
      }
    }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) {
      return {
        ok: false,
        mode: 'remote',
        reason: 'invalid-url',
        detail: `地址格式不对（${raw}）：仅支持 http:// 或 https:// 地址`,
      }
    }
    if (u.username || u.password) {
      return {
        ok: false,
        mode: 'remote',
        reason: 'invalid-url',
        detail: '地址里不要带用户名或密码，请改用「联动密钥」设置项',
      }
    }
    let path = u.pathname.replace(/\/+$/, '')
    if (path === ROUTE || path.endsWith(ROUTE)) path = path.slice(0, -ROUTE.length)
    return { ok: true, mode: 'remote', base: u.origin + path }
  }

  // 留空：严格保留原有本机端口获取逻辑
  let port = Number(dsh?.webServer?.port)
  if (!Number.isInteger(port) || port <= 0) {
    try { port = Number(new URL(String(env?.DSH_WEB_URL || '')).port) } catch { port = 0 }
  }
  if (Number.isInteger(port) && port > 0 && port < 65536) {
    return { ok: true, mode: 'local', base: `http://127.0.0.1:${port}` }
  }
  return {
    ok: false,
    mode: 'local',
    reason: 'no-local-port',
    detail: '拿不到本机 DSH 端口',
  }
}

/**
 * 调用 dsh-pet 的 HTTP 接口；任何网络/解析异常都不抛，返回结构化失败原因。
 */
export async function callPetApi(base, path, body, { timeoutMs = 4000, token = '', fetchImpl = fetch } = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const headers = { 'content-type': 'application/json' }
  const cleanToken = String(token || '').trim()
  if (cleanToken) headers[TOKEN_HEADER] = cleanToken

  try {
    const res = await fetchImpl(base + ROUTE + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body || {}),
      signal: ctrl.signal,
    })
    const ct = String(res.headers?.get?.('content-type') || '').toLowerCase()
    const parsed = await res.json().catch(() => null)

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        reason: parsed?.reason || 'unauthorized',
        message: parsed?.message || `鉴权或来源校验未通过（HTTP ${res.status}）`,
      }
    }
    if (res.status === 404) {
      return {
        ok: false,
        status: 404,
        reason: 'not-installed',
        message: '接口不存在（HTTP 404），对方可能未安装或未启用 dsh-pet 插件，或填错了端口',
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      const looksLikeNonPet = !res.ok || (ct && !ct.includes('json'))
      return {
        ok: false,
        status: res.status,
        reason: looksLikeNonPet ? 'not-installed' : 'bad-json',
        message: looksLikeNonPet ? `返回不是桌宠接口响应（HTTP ${res.status}），请检查对方是否已装 dsh-pet` : '返回数据无法解析',
      }
    }
    if (!res.ok && parsed.ok !== false) {
      return { ...parsed, ok: false, status: res.status, reason: parsed.reason || `http-${res.status}` }
    }
    return parsed
  } catch (error) {
    const isAbort = error?.name === 'AbortError' || ctrl.signal.aborted
    const code = error?.cause?.code || error?.code || ''
    return {
      ok: false,
      reason: isAbort ? 'timeout' : 'unreachable',
      code,
      message: isAbort ? `请求超时（>${timeoutMs}ms）` : String(code || error?.message || '连接失败'),
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 把失败结果翻译成清晰的人话说明（供 debug 日志与面板测试提示共用）。 */
export function describeFailure(res, target) {
  const where = target?.mode === 'remote' ? `远程桌宠（${target.base}）` : '本机桌宠'
  const reason = res?.reason || ''
  if (reason === 'invalid-url' || reason === 'no-local-port') return res.detail || reason
  if (reason === 'timeout') {
    return target?.mode === 'remote'
      ? `连接${where}超时：请检查家里电脑是否开机、两边 Tailscale 是否登录同一账号、以及 Windows 防火墙是否放行端口`
      : `连接${where}超时`
  }
  if (reason === 'unreachable') {
    const code = res?.code || res?.message || ''
    return target?.mode === 'remote'
      ? `连不上${where}（${code}）：请确认家里 DSH 已启动、已开启跨电脑接收模式、且地址和端口没填错`
      : `连不上${where}（${code}）`
  }
  if (reason === 'unauthorized' || reason === 'forbidden') {
    return `${where}拒绝访问（${reason}）：如果设置了联动密钥，请确认两边一致`
  }
  if (reason === 'not-installed') {
    return `${where}未找到桌宠接口：请确认对方已安装并启用 dsh-pet 插件，且端口正确`
  }
  if (reason === 'unknown-pet') return `${where}里找不到对应的桌宠 id`
  if (reason === 'locked') return `${where}正忙（被其他操作占用）`
  if (reason === 'pet-not-displayed') return `${where}当前没有在桌面上显示`
  if (reason === 'bad-request') return `${where}拒绝请求（bad-request）：对方 dsh-pet 版本可能过旧，请更新插件`
  return `${where}返回失败（${reason || res?.message || 'unknown'}）`
}

/** 气泡里放不下长篇：按句号截到 maxChars 以内。 */
export function bubbleText(text, maxChars) {
  const t = String(text || '').replace(/\[[^\]]{0,20}\]/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  if (t.length <= maxChars) return t
  const cut = t.slice(0, maxChars)
  const end = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('~'))
  return (end > maxChars * 0.4 ? cut.slice(0, end + 1) : cut) + (end > maxChars * 0.4 ? '' : '…')
}

/**
 * 把一句话投喂给本机或远程桌宠（拿锁 → 写气泡/可选念出来 → 等显示完 → 必定还锁）。
 * 失败绝不抛出，只记 debug 日志并返回结果对象。
 */
export async function deliverToPet({
  text,
  settings = {},
  dsh = undefined,
  env = process.env,
  log = undefined,
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  holdMsOverride = undefined,
} = {}) {
  const target = resolvePetBaseUrl(settings, dsh, env)
  if (!target.ok) {
    log?.debug?.(`桌宠联动：跳过（${target.reason}）${target.detail}`)
    return { ok: false, reason: target.reason, mode: target.mode, message: target.detail }
  }

  const timeoutMs = target.mode === 'remote' ? 6000 : 4000
  const callOpts = { timeoutMs, token: settings.petToken, fetchImpl }
  const pet = encodeURIComponent(String(settings.petId || 'main'))

  // dsh-pet v0.4+ 的取锁 / 投喂要求明说 surface；取锁不挑显示端 → any
  const lock = await callPetApi(target.base, `/lock?pet=${pet}&surface=any`, {}, callOpts)
  if (!lock || !lock.lockId) {
    const msg = describeFailure(lock, target)
    log?.debug?.(`桌宠联动：没拿到占用锁（${lock?.reason || 'unknown'}）${msg}`)
    return { ok: false, reason: lock?.reason || 'lock-failed', mode: target.mode, base: target.base, message: msg }
  }

  const ms = Math.min(60, Math.max(3, Number(settings.durationSec) || 12)) * 1000
  const holdMs = holdMsOverride !== undefined ? holdMsOverride : ms
  const body = {
    text: bubbleText(text, Math.max(10, Number(settings.maxChars) || 60)),
    duration: ms,
    anim: settings.anim !== false,
  }
  // speak：先按桌面端念（voice=always 不再看桌宠的「语音播报」总开关）；桌宠只在网页端显示时退到网页端念；再退到只出气泡。
  const tries = settings.speak === true ? ['desktop&voice=always', 'web&voice=always', 'any'] : ['any']
  let r = null
  try {
    for (const sf of tries) {
      r = await callPetApi(target.base, `/broadcast?pet=${pet}&lock=${encodeURIComponent(lock.lockId)}&surface=${sf}`, body, callOpts)
      if (r?.ok || r?.reason !== 'pet-not-displayed') break
    }
    if (!r?.ok) {
      const msg = describeFailure(r, target)
      log?.debug?.(`桌宠联动：气泡没写进去（${r?.reason || 'unknown'}）${msg}`)
      return { ok: false, reason: r?.reason || 'broadcast-failed', mode: target.mode, base: target.base, message: msg }
    }
    if (holdMs > 0) await sleepImpl(holdMs)
    return { ok: true, mode: target.mode, base: target.base, spoke: settings.speak === true, message: '已发送到桌宠' }
  } finally {
    await callPetApi(target.base, `/lock/release?pet=${pet}`, { lockId: lock.lockId }, callOpts)
  }
}

export default {
  id: 'petlink',
  name: '桌宠联动',
  version: '1.1.0',
  api: 1,
  description: '她在 QQ 里回你的话，同步让 dsh-pet 桌宠在桌面上说出来（支持本机和跨电脑 Tailscale 联动）。默认关；不调模型，不额外花钱。',
  tab: 'pet',
  defaults: {
    enabled: false,     // 默认关：由用户自己决定
    petId: 'main',      // dsh-pet 里桌宠的 id（默认那只叫 main）
    petBaseUrl: '',     // 远程桌宠地址：留空走本机；桌宠在另一台电脑时填 http://<Tailscale地址>:<端口>
    petToken: '',       // 可选共享密钥：跨电脑时可设，与桌宠电脑一致；留空不校验
    scope: 'owner',     // owner = 只同步主人私聊 / all = 所有私聊和群
    durationSec: 12,    // 气泡显示几秒
    maxChars: 60,       // 气泡最多几个字
    anim: true,         // 说话时播一次说话动画
    speak: false,       // 同时让桌宠把回复念出来（用桌宠的语音；装了 BreezeBlue 并共享时就是那个声音）
  },
  settings: [
    { key: 'enabled', label: '启用桌宠联动', type: 'boolean', hint: '需要先安装 dsh-pet 插件' },
    { key: 'petId', label: '桌宠 id', type: 'string', hint: 'dsh-pet 里的宠物 id，默认 main' },
    { key: 'petBaseUrl', label: '桌宠地址（远程）', type: 'string', hint: '留空 = 本机桌宠；桌宠在另一台电脑上时填那台电脑的 Tailscale 地址和端口（如 http://100.x.x.x:7340）' },
    { key: 'petToken', label: '联动密钥（可选）', type: 'password', hint: '跨电脑时可选填，需与桌宠电脑一致；留空表示仅靠 Tailscale 内网隔离' },
    { key: 'speak', label: '同时念出来', type: 'boolean', hint: '让桌面桌宠把回复用语音念出来' },
    { key: 'durationSec', label: '气泡显示秒数', type: 'number', min: 3, max: 60 },
  ],

  setup(api) {
    const queue = []
    let running = false

    async function show(text) {
      await deliverToPet({
        text,
        settings: api.settings(),
        dsh: api.dsh,
        log: api.log,
      })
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

    // 面板「发一条测试消息」按钮：即时验证本机或远程桌宠连通与语音播报
    api.route?.('/petlink/test', async (req) => {
      const b = (await api.core?.http?.body?.(req).catch(() => ({}))) || {}
      const saved = api.settings()
      const settings = {
        ...saved,
        ...(typeof b.petBaseUrl === 'string' ? { petBaseUrl: b.petBaseUrl } : {}),
        ...(typeof b.petId === 'string' && b.petId.trim() ? { petId: b.petId.trim() } : {}),
        ...(typeof b.speak === 'boolean' ? { speak: b.speak } : {}),
        ...(typeof b.petToken === 'string' && b.petToken ? { petToken: b.petToken } : {}),
      }
      const text = String(b.text || '联动测试').trim() || '联动测试'
      const r = await deliverToPet({
        text,
        settings,
        dsh: api.dsh,
        log: api.log,
        holdMsOverride: 2500,
      })
      if (r.ok) {
        const modeLabel = r.mode === 'remote' ? `远程桌宠（${r.base}）` : '本机桌宠'
        return { ok: true, mode: r.mode, base: r.base, message: `测试消息已送到${modeLabel}${settings.speak ? '（已要求语音念出）' : ''}` }
      }
      return { ok: false, reason: r.reason, mode: r.mode, base: r.base, message: r.message }
    })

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
