// fork：BreezeBlue（Breeze TTS 2）云端语音。
//
// 接口按官方文档 https://docs.breezeblue.ai/ （2026-11 版）：
//   鉴权：请求头 xi-api-key: brz_…
//   合成：POST /v1/text-to-speech/{voice_id}?output_format=mp3   JSON { text, model_id, language_code, instructions?, voice_settings? }
//        text 默认上限 1000 字；返回音频二进制
//   克隆：POST /v1/voice-previews/clone   multipart：files（一个音频，≥3 秒，≤5MB）、name、reference_language_code=zh、remove_background_noise
//        → { generated_voice_id, requires_verification }
//   试听：GET  /v1/voice-previews/{generated_voice_id}/stream?output_format=mp3
//   保存：POST /v1/voice-previews/{generated_voice_id}/save   JSON { voice_name, language_code } → { voice_id, … }（占一个声音槽位）
//   错误：JSON { code, detail, error }；429 / 503 可能带 Retry-After
//
// API Key 只存本机配置（config.voice.breeze.apiKey，属于不回传面板的密钥字段）。

export const BREEZE_BASE = 'https://api.breeze.blue'
export const BREEZE_TEXT_LIMIT = 1000
export const BREEZE_CLONE_MAX_BYTES = 5 * 1024 * 1024

/** 把 Breeze 的错误翻译成人话。 */
export function breezeError(status, body) {
  const detail = body && (body.detail || body.error || body.code) ? String(body.detail || body.error || body.code) : ''
  const hint = {
    401: 'API Key 不对或已失效，去 BreezeBlue 控制台重新复制一个',
    403: '这个 API Key 没有权限，或者积分 / 套餐不够',
    404: '找不到这个声音（voice_id 不对，或者声音已删除）',
    422: '参数不对',
    429: '请求太频繁，等一会儿再试',
    503: 'BreezeBlue 暂时忙不过来，稍后再试',
    504: 'BreezeBlue 超时了，稍后再试',
  }[status] || `HTTP ${status}`
  return new Error(`Breeze：${hint}${detail ? '（' + detail.slice(0, 160) + '）' : ''}`)
}

async function readError(res) {
  let body = null
  try { body = await res.json() } catch (error) {}
  return breezeError(res.status, body)
}

function headers(apiKey, extra = {}) {
  const key = String(apiKey || '').trim()
  if (!key) throw new Error('Breeze：还没填 API Key（以 brz_ 开头，在 BreezeBlue 控制台 → Developer → API Keys 创建）')
  return { 'xi-api-key': key, ...extra }
}

/** 超长文字按句子截到上限以内（Breeze 默认单次最多 1000 字）。 */
export function clipForBreeze(text, limit = BREEZE_TEXT_LIMIT) {
  const t = String(text || '').trim()
  if (t.length <= limit) return t
  const cut = t.slice(0, limit)
  const end = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('.'), cut.lastIndexOf('\n'))
  return end > limit * 0.5 ? cut.slice(0, end + 1) : cut
}

/**
 * 合成一段语音，返回音频 Buffer（mp3）。
 * @param {string} text
 * @param {object} c config.voice.breeze
 * @param {typeof fetch} [fetchImpl]
 */
export async function breezeSpeech(text, c = {}, fetchImpl = fetch) {
  const voiceId = String(c.voiceId || '').trim()
  if (!voiceId) throw new Error('Breeze：还没有声音（先在「语音」页上传样本克隆一个，或填已有的 voice_id）')
  const body = { text: clipForBreeze(text), model_id: String(c.model || 'breeze-tts-2'), language_code: String(c.language || 'zh') }
  const instructions = String(c.instructions || '').trim()
  if (instructions) body.instructions = instructions
  const speed = Number(c.speed)
  body.voice_settings = { speed: Number.isFinite(speed) ? Math.min(2, Math.max(0.5, speed)) : 1, use_speaker_boost: c.speakerBoost !== false }
  const res = await fetchImpl(`${BREEZE_BASE}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3`, {
    method: 'POST',
    headers: headers(c.apiKey, { 'content-type': 'application/json' }),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  })
  if (!res.ok) throw await readError(res)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 400) throw new Error('Breeze：返回的音频太短')
  return buf
}

/** 上传样本，生成克隆预览。返回 { generatedVoiceId, requiresVerification }。 */
export async function breezeClonePreview({ apiKey, buf, filename = 'sample.mp3', name = '', denoise = false, chinese = true }, fetchImpl = fetch) {
  if (!buf || !buf.length) throw new Error('样本文件是空的')
  if (buf.length > BREEZE_CLONE_MAX_BYTES) throw new Error('样本超过 5MB：剪短一点（Breeze 只分析前 60 秒，保留最多 30 秒）')
  const form = new FormData()
  form.append('files', new Blob([buf]), filename)
  if (name) form.append('name', String(name).slice(0, 80))
  if (chinese) form.append('reference_language_code', 'zh')
  form.append('remove_background_noise', denoise ? 'true' : 'false')
  const res = await fetchImpl(`${BREEZE_BASE}/v1/voice-previews/clone`, { method: 'POST', headers: headers(apiKey), body: form, signal: AbortSignal.timeout(180000) })
  if (!res.ok) throw await readError(res)
  const j = await res.json()
  if (!j || !j.generated_voice_id) throw new Error('Breeze：没拿到预览编号')
  return { generatedVoiceId: String(j.generated_voice_id), requiresVerification: Boolean(j.requires_verification) }
}

/** 下载克隆预览的试听音频（mp3 Buffer）。 */
export async function breezePreviewAudio({ apiKey, generatedVoiceId }, fetchImpl = fetch) {
  const res = await fetchImpl(`${BREEZE_BASE}/v1/voice-previews/${encodeURIComponent(generatedVoiceId)}/stream?output_format=mp3`, { headers: headers(apiKey), signal: AbortSignal.timeout(60000) })
  if (!res.ok) throw await readError(res)
  return Buffer.from(await res.arrayBuffer())
}

/** 保存预览为正式声音（占一个声音槽位）。返回 voice_id。 */
export async function breezeSaveVoice({ apiKey, generatedVoiceId, name = '', language = 'zh' }, fetchImpl = fetch) {
  const body = { language_code: language || 'zh' }
  if (name) body.voice_name = String(name).slice(0, 80)
  const res = await fetchImpl(`${BREEZE_BASE}/v1/voice-previews/${encodeURIComponent(generatedVoiceId)}/save`, {
    method: 'POST',
    headers: headers(apiKey, { 'content-type': 'application/json' }),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  })
  if (!res.ok) throw await readError(res)
  const j = await res.json()
  if (!j || !j.voice_id) throw new Error('Breeze：保存成功但没拿到 voice_id')
  return { voiceId: String(j.voice_id), name: String(j.name || name || '') }
}
