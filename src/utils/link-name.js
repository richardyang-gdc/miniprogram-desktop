/**
 * 从粘贴的链接里提取名称（纯函数，无副作用，便于测试）。
 *
 * 支持的格式（只从「明确带有名称」的链接提取，提取不到返回空字符串）：
 *   1. #小程序://腾讯文档/d9H9xhdlPgkYuVD  → 腾讯文档
 *      小程序://网易云音乐听歌/OmQU...      → 网易云音乐听歌
 *      也兼容没有尾部斜杠/参数的形式。
 *   2. #自定义前缀://名称/xxx（非 http/https）→ 名称
 *      为将来其它短链前缀预留，不影响现有小程序链接。
 *   3. 带 name/title 查询参数的链接 → 参数值（部分文章链接会带）。
 *
 * 不提取的情况（返回 ''）：
 *   - https://mp.weixin.qq.com/s/xxx 这类公众号文章短链，本身不含名称；
 *     域名不能被当成名称，故明确排除 http/https 协议。
 *   - 纯 appid（wx 开头）、空串、非字符串。
 */

function safeDecode(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    return decodeURIComponent(value) || value;
  } catch (e) {
    return value; // 含不完整 % 转义时按原样返回
  }
}

function extractName(text) {
  if (typeof text !== 'string') return '';
  const s = text.trim();
  if (!s) return '';

  // 1) 小程序短链：#小程序://名称/xxx（也兼容无 # 前缀、无尾部路径）
  const mini = s.match(/#?小程序:\/\/([^/?#\s]+)/);
  if (mini && mini[1]) return safeDecode(mini[1]);

  // 2) 其它自定义短链前缀：#前缀://名称/xxx，但排除 http/https
  const custom = s.match(/^#?([^\s:/?#]{1,20}):\/\/([^/?#\s]+)/);
  if (custom && custom[1] && custom[2]) {
    const scheme = custom[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return safeDecode(custom[2]);
  }

  // 3) 查询参数里的 name/title（部分文章链接会带）
  const query = s.match(/[?&](?:name|title)=([^&#\s]+)/i);
  if (query && query[1]) return safeDecode(query[1]);

  // 文章短链、纯 appid 等不含名称的格式：不提取
  return '';
}

module.exports = {
  extractName: extractName
};
