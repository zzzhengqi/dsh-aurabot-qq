// fork：对话长度控制 —— 数轮数、到上限优先压缩、压不了就换新会话、关掉就不管。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createContextGuard, normalizeContext } from '../src/features/context-guard.js'

const silent = { info() {}, warn() {}, debug() {} }

function setup({ compaction, status = 'idle', context = {} } = {}) {
  let m = { chats: { 'private:1': { sessionId: 's1' } } }
  const calls = { compact: 0, reset: 0, options: null }
  const agent = { status, session: { id: 's1' }, runMaintenance() {} }
  const dsh = { get: (name) => (name === 'agentPresets' ? { serviceFor: (_a, n) => (n === 'compaction' ? compaction : undefined) } : undefined) }
  const guard = createContextGuard({
    dsh,
    getConfig: () => ({ context: { compactEveryTurns: 6, ...context } }),
    log: silent,
    map: () => m,
    saveMap: (next) => { m = next },
    resolveAgent: async () => agent,
    resetChat: (id) => { calls.reset++; delete m.chats[id]; return true },
    targetOf: async () => ({ provider: 'p', model: 'x' }),
  })
  return { guard, calls, map: () => m }
}

test('没到上限只计数', async () => {
  const { guard, map } = setup()
  for (let i = 0; i < 5; i++) assert.equal(await guard.afterTurn('private:1'), 'counting')
  assert.equal(map().chats['private:1'].turns, 5)
})

test('到上限：用 DSH 的 compaction 压缩，计数清零，带上当前模型', async () => {
  const calls = { n: 0, ctx: null }
  const compaction = { compactNow: async (ctx) => { calls.n++; calls.ctx = ctx; return { shadowedSeqs: [1] } } }
  const { guard, map } = setup({ compaction })
  for (let i = 0; i < 5; i++) await guard.afterTurn('private:1')
  assert.equal(await guard.afterTurn('private:1'), 'compacted')
  assert.equal(calls.n, 1)
  assert.deepEqual(calls.ctx.options, { provider: 'p', model: 'x' })
  assert.equal(map().chats['private:1'].turns, 0)
})

test('宿主没有 compaction：换新会话', async () => {
  const { guard, calls } = setup({ compaction: undefined })
  for (let i = 0; i < 5; i++) await guard.afterTurn('private:1')
  assert.equal(await guard.afterTurn('private:1'), 'rotated')
  assert.equal(calls.reset, 1)
})

test('压缩失败 + fallback=none：不换会话，只清计数', async () => {
  const compaction = { compactNow: async () => { throw new Error('boom') } }
  const { guard, calls, map } = setup({ compaction, context: { fallback: 'none' } })
  for (let i = 0; i < 5; i++) await guard.afterTurn('private:1')
  assert.equal(await guard.afterTurn('private:1'), 'skipped')
  assert.equal(calls.reset, 0)
  assert.equal(map().chats['private:1'].turns, 0)
})

test('她还在忙：这次不动，下一轮再试', async () => {
  const compaction = { compactNow: async () => ({}) }
  const { guard } = setup({ compaction, status: 'running' })
  for (let i = 0; i < 5; i++) await guard.afterTurn('private:1')
  assert.equal(await guard.afterTurn('private:1'), 'busy')
})

test('关掉 / 后台会话：不计数', async () => {
  const { guard, map } = setup({ context: { enabled: false } })
  assert.equal(await guard.afterTurn('private:1'), 'off')
  assert.equal(await guard.afterTurn('system:diary'), 'off')
  assert.equal(map().chats['private:1'].turns, undefined)
})

test('设置收敛：轮数夹在 6–200，未知 fallback 回 rotate', () => {
  assert.deepEqual(normalizeContext({ compactEveryTurns: 1, fallback: 'x' }), { enabled: true, compactEveryTurns: 6, fallback: 'rotate' })
  assert.equal(normalizeContext({ compactEveryTurns: 999 }).compactEveryTurns, 200)
  assert.deepEqual(normalizeContext(undefined), { enabled: true, compactEveryTurns: 30, fallback: 'rotate' })
})
