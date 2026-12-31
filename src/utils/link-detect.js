/**
 * 从剪贴板文本识别可创建的图标类型（纯函数，无副作用，便于测试）。
 *
 * 目前支持两类（与 item-kinds.creatable 中可粘贴创建的类型一致）：
 *   1. miniapp：#小程序://名称/xxx（微信「复制链接」得到的短链）
 *   2. article：https://mp.weixin.qq.com/s/xxx 或 /s?__biz=...（公众号文章）
 *
 * 返回：
 *   { ok: true, kind, field, name } —— field 为该类型在设置面板中的链接字段名
 *   { ok: false, hint }             —— hint 为识别出的链接类型（识别不出时为 ''）
 */

const linkName = require('./link-name.js');

const MINIAPP_RE = /#?小程序:\/\/([^/?#\s]+)/;
const ARTICLE_RE = /^(?:https?:\/\/)?mp\.weixin\.qq\.com\/s(?:[/?#]|$)/i;

function unknownHint(text) {
  if (!text) return '';
  // 越具体的类型越靠前
  if (/channels\.weixin\.qq\.com/i.test(text) || /#?视频号:\/\//.test(text)
    || /\/sph\/[0-9A-Za-z_-]+/i.test(text) || /\bsph[0-9A-Za-z]+/.test(text)
    || text.indexOf('视频号') > -1) {
    return '视频号链接';
  }
  if (/music\.163\.com|music\.qq\.com|y\.qq\.com|ryqq/i.test(text)
    || /#?音乐:\/\//.test(text) || /QQ音乐|网易云音乐|音乐/.test(text)) {
    return '音乐链接';
  }
  if (/^wx[0-9a-f]{16}$/i.test(text)) return '小程序 AppID';
  if (/^(?:https?:\/\/)?mp\.weixin\.qq\.com\//i.test(text)) return '公众号链接';
  if (/^https?:\/\//i.test(text)) return '网页链接';
  return '';
}

function detect(text) {
  if (typeof text !== 'string') return { ok: false, hint: '' };
  const s = text.trim();
  if (!s) return { ok: false, hint: '' };

  const mini = s.match(MINIAPP_RE);
  if (mini && mini[1]) {
    return {
      ok: true,
      kind: 'miniapp',
      field: 'link',
      name: linkName.extractName(s) || '新建小程序'
    };
  }

  if (ARTICLE_RE.test(s)) {
    return {
      ok: true,
      kind: 'article',
      field: 'url',
      name: linkName.extractName(s) || '新建文章'
    };
  }

  return { ok: false, hint: unknownHint(s) };
}

function unsupportedMessage(result) {
  if (result && result.hint) {
    return '暂不支持' + result.hint + '，目前仅支持小程序和公众号文章链接。';
  }
  return '目前仅支持小程序和公众号文章链接，请复制链接后重试。';
}

module.exports = {
  detect: detect,
  unsupportedMessage: unsupportedMessage
};
