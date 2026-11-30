// fork：把 BreezeBlue 声音借给 dsh-pet 桌宠（桌宠说话、手势回应都用同一个嗓子）。
//
// 走 dsh-pet 公开的宿主侧 Cordis 服务 petApi7340.voice.register({ id, name, synthesize })：
//   - 进程内函数调用，不经端口；API Key 留在 Aurabot 里，dsh-pet 拿到的只是一个「给文字、回 mp3」的函数；
//   - dsh-pet 自己按「来源 id + 文本」把合成结果缓存到本机，同一句只合成一次，之后直接播缓存。
// 来源 id 里带上声音参数的指纹：换了声音 / 语速 / 表演提示，旧缓存自然不再命中。
// 没装 dsh-pet、没填 Key 或声音、用户关了「桌宠也用这个声音」：不注册，桌宠用它自带的语音。

import { createHash } from 'node:crypto'
import { breezeSpeech } from '../voice/breeze.js'

/** 定时对账间隔：dsh-pet 可能晚于 Aurabot 启动，配置也可能随时被改。 */
export const PET_VOICE_SYNC_MS = 2_000

/** 当前配置下应当注册的来源 id；不该注册时返回空串。 */
export function petVoiceKey(cfg) {
  const b = cfg && cfg.voice && cfg.voice.breeze
  if (!b || b.shareWithPet === false) return ''
  if (!String(b.apiKey || '').trim() || !String(b.voiceId || '').trim()) return ''
  const fp = [b.voiceId, b.model, b.language, b.speed, b.instructions, b.speakerBoost].map((v) => String(v ?? '')).join('\n')
  return 'aurabot-breeze-' + createHash('sha1').update(fp).digest('hex').slice(0, 12)
}

/**
 * @param {object} deps
 * @param {() => any} deps.petApi 取 dsh-pet 的宿主侧服务（拿不到返回 undefined）
 * @param {() => object} deps.getConfig
 * @param {object} [deps.log]
 * @param {Function} [deps.speech] 合成函数（测试注入），默认 breezeSpeech
 */
export function createPetVoiceShare({ petApi, getConfig, log, speech = breezeSpeech }) {
  let key = ''
  let dispose = null
  let registeredWith = null

  function clear() {
    if (dispose) {
      try { dispose() } catch { /* dsh-pet 已卸载 */ }
    }
    dispose = null
    registeredWith = null
    key = ''
  }

  /** 让注册状态追上当前配置与 dsh-pet 是否在场。 */
  function sync() {
    let api
    try { api = petApi() } catch { api = undefined }
    const reg = api && api.voice && typeof api.voice.register === 'function' ? api.voice : null
    const want = reg ? petVoiceKey(getConfig()) : ''
    if (want === key && registeredWith === reg) return
    clear()
    if (!want) return
    try {
      dispose = reg.register({
        id: want,
        name: 'Aurabot · BreezeBlue',
        // 每次合成都读最新配置：Key 改了不用重新注册（Key 不影响音色，不进指纹）
        synthesize: async ({ text }) => new Uint8Array(await speech(text, getConfig().voice.breeze)),
      })
      key = want
      registeredWith = reg
      log?.info?.('桌宠语音：已把 BreezeBlue 声音借给 dsh-pet')
    } catch (error) {
      log?.debug?.('桌宠语音：注册失败', error?.message)
    }
  }

  return { sync, dispose: clear, current: () => key }
}
