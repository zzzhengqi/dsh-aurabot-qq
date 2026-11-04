// fork：对话长度控制。
//
// 问题：每个 QQ 聊天对应一个长期 DSH 会话，只有手动「重新开始」才换新会话；
// 每一轮都把整段历史发给模型，越聊越慢、越费钱。
//
// 做法：每个聊天数自己完成了几轮，到了上限（默认 30 轮）就在她空闲时压缩一次：
//   1. 优先用 DSH 自带的 compaction 服务（和官方 dsh-qqbot 的 /compact 同一个接口）：
//      旧历史换成一段摘要，会话不变，最近的上下文接得上；
//   2. 宿主没有 compaction 或压缩失败时，按设置换新会话（旧会话归档，侧栏里还能找回）。
//      长期记忆、人物小档案、相处经验都存在记忆库里，换会话不会忘掉人。
// 计数存在会话映射里（map().chats[chatId].turns），重启不丢。

/** 默认设置；面板「心情与记忆」页可改。 */
export const CONTEXT_DEFAULTS = { enabled: true, compactEveryTurns: 30, fallback: 'rotate' }

/** 把设置收敛成合法值。 */
export function normalizeContext(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const n = Math.round(Number(src.compactEveryTurns))
  return {
    enabled: src.enabled === undefined ? CONTEXT_DEFAULTS.enabled : Boolean(src.enabled),
    compactEveryTurns: Number.isFinite(n) ? Math.min(200, Math.max(6, n)) : CONTEXT_DEFAULTS.compactEveryTurns,
    fallback: src.fallback === 'none' ? 'none' : 'rotate',
  }
}

/**
 * @param {object} deps
 * @param {object} deps.dsh            宿主上下文
 * @param {() => object} deps.getConfig
 * @param {object} deps.log
 * @param {() => object} deps.map      读会话映射
 * @param {(m: object) => void} deps.saveMap
 * @param {(sid: string) => Promise<object>} deps.resolveAgent
 * @param {(chatId: string) => boolean} deps.resetChat  归档会话、下一条消息开新会话
 * @param {(chatId: string) => Promise<object|null>} deps.targetOf  这个聊天当前用的模型
 */
export function createContextGuard({ dsh, getConfig, log, map, saveMap, resolveAgent, resetChat, targetOf }) {
  const busy = new Set()

  async function compactionFor(agent) {
    const presets = dsh.get?.('agentPresets')
    try {
      const found = presets && typeof presets.serviceFor === 'function' ? presets.serviceFor(agent, 'compaction') : undefined
      if (found) return found
    } catch (error) {}
    try {
      const mod = await import('@deepseek-ai/dsh-agent-presets')
      if (typeof mod.serviceForAgent === 'function') {
        const found = mod.serviceForAgent(dsh, agent, 'compaction')
        if (found) return found
      }
    } catch (error) {}
    return dsh.get?.('compaction')
  }

  /** 一轮正常结束、回复发完之后调用。返回做了什么，便于日志与测试。 */
  async function afterTurn(chatId) {
    const opt = normalizeContext(getConfig().context)
    if (!opt.enabled || !chatId || chatId.startsWith('system:')) return 'off'
    const m = map()
    const entry = m.chats?.[chatId]
    if (!entry || !entry.sessionId) return 'no-session'
    entry.turns = (Number(entry.turns) || 0) + 1
    saveMap(m)
    if (entry.turns < opt.compactEveryTurns || busy.has(chatId)) return 'counting'
    busy.add(chatId)
    try {
      const agent = await resolveAgent(entry.sessionId)
      if (agent && agent.status && agent.status !== 'idle') return 'busy' // 下一轮结束再试
      const compaction = agent ? await compactionFor(agent) : null
      if (compaction && typeof compaction.compactNow === 'function') {
        try {
          const target = await targetOf(chatId)
          await compaction.compactNow({
            session: agent.session,
            options: { provider: target?.provider, model: target?.model },
            runMaintenance: typeof agent.runMaintenance === 'function' ? agent.runMaintenance.bind(agent) : undefined,
          }, new AbortController().signal)
          resetCount(chatId)
          log.info(`${chatId} 聊满 ${opt.compactEveryTurns} 轮，旧对话已压缩成摘要`)
          return 'compacted'
        } catch (error) {
          if (error && error.code === 'summary') { resetCount(chatId); return 'compacted' } // 历史还不够长，不算失败
          log.warn(`${chatId} 压缩上下文失败：${error?.message || error}`)
        }
      }
      if (opt.fallback === 'rotate') {
        resetChat(chatId)
        log.info(`${chatId} 聊满 ${opt.compactEveryTurns} 轮，换了新会话（长期记忆照常保留）`)
        return 'rotated'
      }
      resetCount(chatId)
      return 'skipped'
    } catch (error) {
      log.warn(`${chatId} 对话长度控制出错：${error?.message || error}`)
      return 'error'
    } finally {
      busy.delete(chatId)
    }
  }

  function resetCount(chatId) {
    const m = map()
    if (m.chats?.[chatId]) {
      m.chats[chatId].turns = 0
      saveMap(m)
    }
  }

  return { afterTurn }
}
