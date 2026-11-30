// fork：桌宠联动（petlink）本机回归、跨电脑远程覆盖、错误静默与日志诊断、语音借用与密钥保护测试。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import petlink, {
  ROUTE,
  TOKEN_HEADER,
  bubbleText,
  callPetApi,
  deliverToPet,
  resolvePetBaseUrl,
} from '../src/modules/petlink/index.js'
import { createPetVoiceShare, petVoiceKey } from '../src/features/pet-voice.js'
import { mergeFromPanel, normalize, publicConfig } from '../src/core/config.js'

test('petlink 默认值保持关闭、只同步主人私聊、远程地址留空', () => {
  assert.equal(petlink.defaults.enabled, false)
  assert.equal(petlink.defaults.scope, 'owner')
  assert.equal(petlink.defaults.petId, 'main')
  assert.equal(petlink.defaults.petBaseUrl, '')
  assert.equal(petlink.defaults.petToken, '')
  assert.equal(petlink.defaults.durationSec, 12)
  assert.equal(petlink.defaults.maxChars, 60)
  assert.equal(petlink.defaults.anim, true)
  assert.ok(petlink.settings.some((s) => s.key === 'petBaseUrl'))
})

test('resolvePetBaseUrl：petBaseUrl 留空时完全保持原有本机端口逻辑', () => {
  const fromWebServer = resolvePetBaseUrl({ petBaseUrl: '' }, { webServer: { port: 3080 } }, {})
  assert.deepEqual(fromWebServer, { ok: true, mode: 'local', base: 'http://127.0.0.1:3080' })

  const fromEnv = resolvePetBaseUrl({ petBaseUrl: '   ' }, {}, { DSH_WEB_URL: 'http://127.0.0.1:54321' })
  assert.deepEqual(fromEnv, { ok: true, mode: 'local', base: 'http://127.0.0.1:54321' })

  const missing = resolvePetBaseUrl({}, {}, {})
  assert.equal(missing.ok, false)
  assert.equal(missing.mode, 'local')
  assert.equal(missing.reason, 'no-local-port')
})

test('resolvePetBaseUrl：填了远程地址时覆盖本机，自动规范尾部斜杠与重复路由前缀', () => {
  const r1 = resolvePetBaseUrl({ petBaseUrl: 'http://100.64.0.8:7340/' }, { webServer: { port: 3080 } }, {})
  assert.deepEqual(r1, { ok: true, mode: 'remote', base: 'http://100.64.0.8:7340' })

  const r2 = resolvePetBaseUrl({ petBaseUrl: 'http://100.64.0.8:3080/dsh-pet-7340/' }, {}, {})
  assert.deepEqual(r2, { ok: true, mode: 'remote', base: 'http://100.64.0.8:3080' })
})

test('resolvePetBaseUrl：地址格式不对时返回 invalid-url，不抛异常', () => {
  for (const bad of ['100.64.0.8:7340', 'ftp://100.64.0.8:7340', 'http://', 'not a url', 'http://user:pass@100.64.0.8:7340']) {
    const r = resolvePetBaseUrl({ petBaseUrl: bad }, { webServer: { port: 3080 } }, {})
    assert.equal(r.ok, false, `expected invalid for ${bad}`)
    assert.equal(r.reason, 'invalid-url')
  }
})

test('deliverToPet：跨电脑远程地址真实 HTTP 端到端（/lock → /broadcast → /lock/release，带密钥与语音）', async () => {
  const seen = []
  const srv = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      seen.push({ url: req.url, token: req.headers[TOKEN_HEADER] || '', body })
      res.setHeader('content-type', 'application/json')
      if (req.url.startsWith(`${ROUTE}/lock?`)) {
        res.end(JSON.stringify({ ok: true, lockId: 'lk-99' }))
      } else if (req.url.startsWith(`${ROUTE}/broadcast?`)) {
        res.end(JSON.stringify({ ok: true }))
      } else if (req.url.startsWith(`${ROUTE}/lock/release?`)) {
        res.end(JSON.stringify({ ok: true }))
      } else {
        res.statusCode = 404
        res.end('not found')
      }
    })
  })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const port = srv.address().port
  try {
    const debugs = []
    const r = await deliverToPet({
      text: '主人晚安呀～',
      settings: {
        petId: 'main',
        petBaseUrl: `http://127.0.0.1:${port}`,
        petToken: 'secret-abc',
        durationSec: 12,
        maxChars: 60,
        anim: true,
        speak: true,
      },
      dsh: { webServer: { port: 9 } }, // 本机故意给坏端口，确认全走远程覆盖
      log: { debug: (...a) => debugs.push(a.join(' ')) },
      sleepImpl: async () => {},
    })
    assert.equal(r.ok, true)
    assert.equal(r.mode, 'remote')
    assert.equal(seen.length, 3)
    assert.equal(seen[0].url, `${ROUTE}/lock?pet=main&surface=any`)
    assert.equal(seen[0].token, 'secret-abc')
    assert.equal(seen[1].url, `${ROUTE}/broadcast?pet=main&lock=lk-99&surface=desktop&voice=always`)
    assert.equal(seen[1].body.text, '主人晚安呀～')
    assert.equal(seen[1].token, 'secret-abc')
    assert.equal(seen[2].url, `${ROUTE}/lock/release?pet=main`)
    assert.deepEqual(seen[2].body, { lockId: 'lk-99' })
    assert.equal(debugs.length, 0)
  } finally {
    await new Promise((resolve) => srv.close(resolve))
  }
})

test('deliverToPet：speak=true 时桌面端未显示自动回退到 web&voice=always，并必定释放锁', async () => {
  const urls = []
  const fakeFetch = async (url) => {
    urls.push(url)
    if (url.includes('/lock?')) return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: true, lockId: 'lk-2' }) }
    if (url.includes('surface=desktop')) return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: false, reason: 'pet-not-displayed' }) }
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: true }) }
  }
  const r = await deliverToPet({
    text: '在网页端念出来',
    settings: { petId: 'main', petBaseUrl: '', speak: true, durationSec: 5 },
    dsh: { webServer: { port: 3080 } },
    fetchImpl: fakeFetch,
    sleepImpl: async () => {},
  })
  assert.equal(r.ok, true)
  assert.equal(r.mode, 'local')
  assert.deepEqual(urls, [
    `http://127.0.0.1:3080${ROUTE}/lock?pet=main&surface=any`,
    `http://127.0.0.1:3080${ROUTE}/broadcast?pet=main&lock=lk-2&surface=desktop&voice=always`,
    `http://127.0.0.1:3080${ROUTE}/broadcast?pet=main&lock=lk-2&surface=web&voice=always`,
    `http://127.0.0.1:3080${ROUTE}/lock/release?pet=main`,
  ])
})

test('deliverToPet：地址错 / 连不上 / 对方没装桌宠 / 密钥错均静默跳过并记清晰 debug 日志', async () => {
  // 1. 地址格式错
  const d1 = []
  const r1 = await deliverToPet({ text: 'hi', settings: { petBaseUrl: 'bad-url' }, log: { debug: (...a) => d1.push(a.join(' ')) } })
  assert.equal(r1.ok, false)
  assert.equal(r1.reason, 'invalid-url')
  assert.ok(d1.some((m) => m.includes('地址格式不对')))

  // 2. 连不上
  const d2 = []
  const r2 = await deliverToPet({
    text: 'hi',
    settings: { petBaseUrl: 'http://100.64.0.99:7340' },
    log: { debug: (...a) => d2.push(a.join(' ')) },
    fetchImpl: async () => { const e = new Error('fetch failed'); e.cause = { code: 'ECONNREFUSED' }; throw e },
  })
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'unreachable')
  assert.ok(d2.some((m) => m.includes('连不上') && m.includes('ECONNREFUSED')))

  // 3. 对方没装桌宠（404）
  const d3 = []
  const r3 = await deliverToPet({
    text: 'hi',
    settings: { petBaseUrl: 'http://100.64.0.99:3080' },
    log: { debug: (...a) => d3.push(a.join(' ')) },
    fetchImpl: async () => ({ ok: false, status: 404, headers: new Headers({ 'content-type': 'text/plain' }), json: async () => { throw new Error('not json') } }),
  })
  assert.equal(r3.ok, false)
  assert.equal(r3.reason, 'not-installed')
  assert.ok(d3.some((m) => m.includes('未找到桌宠接口')))

  // 4. 密钥错误（401）
  const d4 = []
  const r4 = await deliverToPet({
    text: 'hi',
    settings: { petBaseUrl: 'http://100.64.0.99:7340', petToken: 'wrong' },
    log: { debug: (...a) => d4.push(a.join(' ')) },
    fetchImpl: async () => ({ ok: false, status: 401, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ ok: false, reason: 'unauthorized' }) }),
  })
  assert.equal(r4.ok, false)
  assert.equal(r4.reason, 'unauthorized')
  assert.ok(d4.some((m) => m.includes('拒绝访问')))
})

test('callPetApi：超时返回 timeout 而不是抛出异常', async () => {
  const r = await callPetApi('http://100.64.0.99:7340', '/lock?pet=main&surface=any', {}, {
    timeoutMs: 25,
    fetchImpl: (_url, { signal }) => new Promise((_res, rej) => {
      signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e) })
    }),
  })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'timeout')
})

test('petToken 密码保护：publicConfig 不回传原文，面板空串保存保留原值、null 清空', () => {
  const cfg = normalize({ ext: { petlink: { enabled: true, petBaseUrl: 'http://100.64.0.2:7340', petToken: 'my-secret' } } })
  const pub = publicConfig(cfg)
  assert.equal(pub.ext.petlink.petToken, '')
  assert.equal(pub.ext.petlink.petTokenSet, true)

  const kept = mergeFromPanel(cfg, { ext: { petlink: { enabled: true, petToken: '' } } })
  assert.equal(kept.ext.petlink.petToken, 'my-secret')

  const cleared = mergeFromPanel(cfg, { ext: { petlink: { enabled: true, petToken: null } } })
  assert.equal(cleared.ext.petlink.petToken, '')
})

test('petVoiceShare：BreezeBlue 声音按配置注册与注销', async () => {
  let registered = null
  let disposed = false
  const cfg = normalize({ voice: { breeze: { apiKey: 'brz_test', voiceId: 'voc_1', shareWithPet: true } } })
  const share = createPetVoiceShare({
    petApi: () => ({
      voice: {
        register: (p) => { registered = p; return () => { disposed = true } },
      },
    }),
    getConfig: () => cfg,
    speech: async (t) => Buffer.from('mp3:' + t),
  })
  assert.ok(petVoiceKey(cfg).startsWith('aurabot-breeze-'))
  share.sync()
  assert.ok(registered)
  const audio = await registered.synthesize({ text: '你好' })
  assert.equal(Buffer.from(audio).toString('utf8'), 'mp3:你好')
  share.dispose()
  assert.equal(disposed, true)
  assert.equal(bubbleText('测试一下', 10), '测试一下')
})
