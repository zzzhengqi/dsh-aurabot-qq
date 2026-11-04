// 内置模块清单（按启动顺序）。
// fork：停用了 bili（自动刷 B 站、点赞评论违反平台规则，易封号，也和陪伴无关）；源码保留在 src/bili 供空间日记取截图。
//每个模块的说明见各自文件开头；写法和接口见 API.md。

import stickers from './stickers/index.js'
import voice from './voice/index.js'
import mood from './mood/index.js'
import memory from './memory/index.js'
import qqTools from './qq-tools/index.js'
import qqApi from './qq-api/index.js'
import imagegen from './imagegen/index.js'
import diary from './diary/index.js'
import qzoneSocial from './qzone-social/index.js'
import speakup from './speakup/index.js'
import purpose from './purpose/index.js'
import song from './song/index.js'
import profile from './profile/index.js'
import contacts from './contacts/index.js'
import video from './video/index.js'
import petlink from './petlink/index.js'

export const BUILTINS = [stickers, voice, mood, memory, qqTools, qqApi, imagegen, diary, qzoneSocial, speakup, purpose, song, profile, contacts, video, petlink]
