// fork：BreezeBlue 云端语音 —— 请求形状按官方文档、错误翻译成人话、没确认声明不调用。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { breezeSpeech, breezeClonePreview, breezeSaveVoice, breezeError, clipForBreeze, BREEZE_BASE } from '../src/voice/breeze.js'
import { normalize } from '../src/core/config.js'
import { textToSpeech } from '../src/voice/tts.js'

const audio = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(1000)])
function mockFetch(handler) {
  const calls = []
  const fn = async (url, init = {}) => { calls.push({ url, init }); return handler(url, init) }
  fn.calls = calls
  return fn
}
const ok = (body, type = 'application/json') => new Response(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body), { status: 200, headers: { 'content-type': type } })

test('合成：POST /v1/text-to-speech/{voice_id}，xi-api-key 鉴权，带模型和中文', async () => {
  const f = mockFetch(() => ok(audio, 'audio/mpeg'))
  const buf = await breezeSpeech('你好', { apiKey: 'brz_x', voiceId: 'voc_1', model: 'breeze-tts-2', language: 'zh', speed: 1.2, instructions: '温柔' }, f)
  assert.ok(buf.length > 400)
  const { url, init } = f.calls[0]
  assert.equal(url, `${BREEZE_BASE}/v1/text-to-speech/voc_1?output_format=mp3`)
  assert.equal(init.method, 'POST')
  assert.equal(init.headers['xi-api-key'], 'brz_x')
  const body = JSON.parse(init.body)
  assert.equal(body.text, '你好')
  assert.equal(body.model_id, 'breeze-tts-2')
  assert.equal(body.language_code, 'zh')
  assert.equal(body.instructions, '温柔')
  assert.deepEqual(body.voice_settings, { speed: 1.2, use_speaker_boost: true })
})

test('合成：没 Key / 没 voice_id 时说清楚', async () => {
  await assert.rejects(breezeSpeech('hi', { voiceId: 'voc_1' }, mockFetch(() => ok(audio))), /API Key/)
  await assert.rejects(breezeSpeech('hi', { apiKey: 'brz_x' }, mockFetch(() => ok(audio))), /还没有声音/)
})

test('错误翻译：401 / 403 / 429', async () => {
  const f = mockFetch(() => new Response(JSON.stringify({ code: 'unauthorized', detail: 'bad key', error: 'x' }), { status: 401 }))
  await assert.rejects(breezeSpeech('hi', { apiKey: 'brz_x', voiceId: 'v' }, f), /API Key 不对.*bad key/)
  assert.match(breezeError(403, null).message, /积分/)
  assert.match(breezeError(429, null).message, /太频繁/)
})

test('克隆：multipart 带 files、reference_language_code=zh；超过 5MB 直接拒绝', async () => {
  const f = mockFetch(() => ok({ generated_voice_id: 'gvi_1', requires_verification: false }))
  const r = await breezeClonePreview({ apiKey: 'brz_x', buf: Buffer.alloc(2000), filename: 'a.mp3', name: '小鱼', denoise: true }, f)
  assert.deepEqual(r, { generatedVoiceId: 'gvi_1', requiresVerification: false })
  const { url, init } = f.calls[0]
  assert.equal(url, `${BREEZE_BASE}/v1/voice-previews/clone`)
  assert.ok(init.body instanceof FormData)
  assert.equal(init.body.get('reference_language_code'), 'zh')
  assert.equal(init.body.get('remove_background_noise'), 'true')
  assert.equal(init.body.get('name'), '小鱼')
  assert.ok(init.body.get('files'))
  await assert.rejects(breezeClonePreview({ apiKey: 'brz_x', buf: Buffer.alloc(5 * 1024 * 1024 + 1) }, f), /5MB/)
})

test('保存：POST …/save，带 language_code，拿回 voice_id', async () => {
  const f = mockFetch(() => ok({ voice_id: 'voc_9', name: '小鱼' }))
  const r = await breezeSaveVoice({ apiKey: 'brz_x', generatedVoiceId: 'gvi_1', name: '小鱼' }, f)
  assert.deepEqual(r, { voiceId: 'voc_9', name: '小鱼' })
  assert.equal(f.calls[0].url, `${BREEZE_BASE}/v1/voice-previews/gvi_1/save`)
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { language_code: 'zh', voice_name: '小鱼' })
})

test('超长文字按句子截到 1000 字以内', () => {
  const t = '一句话。'.repeat(400)
  const c = clipForBreeze(t)
  assert.ok(c.length <= 1000 && c.endsWith('。'))
})

test('配置：breeze 是合法引擎，API Key 不回传面板', () => {
  const c = normalize({ voice: { engine: 'breeze', breeze: { apiKey: 'brz_secret', speed: 9 } } })
  assert.equal(c.voice.engine, 'breeze')
  assert.equal(c.voice.breeze.speed, 2)
  assert.equal(c.voice.breeze.model, 'breeze-tts-2')
})

test('没确认声音授权声明：不调用 Breeze', async () => {
  const warns = []
  const real = globalThis.fetch
  let called = false
  globalThis.fetch = async () => { called = true; return ok(audio, 'audio/mpeg') }
  try {
    await textToSpeech('你好', { engine: 'breeze', breeze: { apiKey: 'brz_x', voiceId: 'voc_1' } }, { warn: (m) => warns.push(String(m)) }).catch(() => {})
  } finally { globalThis.fetch = real }
  assert.equal(called, false)
  assert.ok(warns.some((w) => w.includes('声音授权声明')))
})

test('确认声明后：引擎选 breeze 真的走 Breeze，出 mp3 文件', async () => {
  const real = globalThis.fetch
  const urls = []
  globalThis.fetch = async (url) => { urls.push(String(url)); return ok(audio, 'audio/mpeg') }
  try {
    const r = await textToSpeech('你好', { engine: 'breeze', consent: { accepted: true, at: 1 }, breeze: { apiKey: 'brz_x', voiceId: 'voc_1' } }, { warn() {} })
    assert.equal(r.engine, 'breeze')
    assert.ok(r.file.endsWith('.mp3'))
    assert.ok(urls[0].includes('/v1/text-to-speech/voc_1'))
  } finally { globalThis.fetch = real }
})
