// fork：自定义音色的授权声明。
//
// 克隆一个人的声音需要本人同意（民法典第 1023 条：对自然人声音的保护参照肖像权；
// 《互联网信息服务深度合成管理规定》第十四条：编辑人声要取得被编辑者单独同意）；
// 已故亲人的声音由近亲属维护（民法典第 994 条）。插件没法替用户核实，所以让用户在导入前
// 自己确认并承担责任：没确认之前，不能导入 RVC 音色，也不会用本地克隆音色引擎（自动退回在线语音）。
// 声明存在 config.voice.consent = { accepted, at }，只在本机。

export const VOICE_CONSENT_TEXT = '我确认：导入或使用的声音是我本人的，或者我已经取得声音主人的同意（已故亲人的声音由我作为近亲属使用），只供我自己私下使用，不用来冒充他人、诈骗或传播。由此产生的责任由我自己承担。'

/** 本地克隆音色引擎：没确认声明时不用它们。 */
export const CLONE_ENGINES = ['gptsovits', 'cosyvoice', 'breeze'] // 通用 HTTP 接口多是在线 TTS，不在此列

export function hasVoiceConsent(voiceCfg) {
  return Boolean(voiceCfg && voiceCfg.consent && voiceCfg.consent.accepted === true)
}

export function normalizeConsent(raw) {
  const accepted = Boolean(raw && raw.accepted === true)
  const at = Number(raw && raw.at)
  return { accepted, at: accepted && Number.isFinite(at) && at > 0 ? at : 0 }
}
