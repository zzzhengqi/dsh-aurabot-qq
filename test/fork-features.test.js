// fork：群聊总开关、声音授权声明、桌宠联动的文字处理。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkAllowed } from '../src/chat/access.js'
import { normalize } from '../src/core/config.js'
import { hasVoiceConsent, normalizeConsent } from '../src/features/voice-consent.js'
import { textToSpeech } from '../src/voice/tts.js'
import { bubbleText } from '../src/modules/petlink/index.js'

test('群聊默认关：新配置不回群，私聊照常', () => {
  const cfg = normalize({ ownerQQ: '1', allow: { private: [], groups: [] } })
  assert.equal(cfg.groupChat, false)
  assert.equal(checkAllowed({ ...cfg, allow: { private: [], groups: ['9'] } }, { kind: 'group', groupId: '9' }).allowed, false)
  assert.equal(checkAllowed(cfg, { kind: 'private', userId: '1' }).allowed, true)
})

test('群聊打开后：只回白名单里的群', () => {
  const cfg = normalize({ ownerQQ: '1', groupChat: true, allow: { groups: ['9'] } })
  assert.equal(checkAllowed(cfg, { kind: 'group', groupId: '9' }).allowed, true)
  assert.equal(checkAllowed(cfg, { kind: 'group', groupId: '8' }).allowed, false)
})

test('老配置已经填了群白名单：升级后群聊保持打开', () => {
  assert.equal(normalize({ allow: { groups: ['9'] } }).groupChat, true)
})

test('声音授权：默认没确认；确认后带时间', () => {
  assert.equal(hasVoiceConsent(normalize({}).voice), false)
  assert.deepEqual(normalizeConsent({ accepted: true, at: 123 }), { accepted: true, at: 123 })
  assert.deepEqual(normalizeConsent({ accepted: 'yes' }), { accepted: false, at: 0 })
})

test('没确认声明：本地克隆引擎不会被调用（直接跳过，不去连 GPT-SoVITS）', async () => {
  const warns = []
  const log = { warn: (m) => warns.push(String(m)) }
  // gptsovits 指向一个不存在的端口：如果真去连会报「gptsovits 失败」；被拦下时只会留「还没确认」这条
  await textToSpeech('你好', { engine: 'gptsovits', gptsovits: { url: 'http://127.0.0.1:9' } }, log).catch(() => {})
  assert.ok(warns.some((w) => w.includes('声音授权声明')), warns.join('\n'))
  assert.ok(!warns.some((w) => w.startsWith('gptsovits 失败')))
})

test('桌宠气泡：去掉表情标签，长文按句号截断', () => {
  assert.equal(bubbleText('好呀[表情:开心]<voice>嗯</voice>', 60), '好呀嗯')
  const long = '今天天气真好。我们出去走走吧！' + '啊'.repeat(80)
  assert.equal(bubbleText(long, 30), '今天天气真好。我们出去走走吧！')
  assert.ok(bubbleText('啊'.repeat(80), 20).endsWith('…'))
})
