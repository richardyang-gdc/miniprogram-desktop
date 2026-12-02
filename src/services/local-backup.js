/**
 * 本地配置备份文件（阶段三修复）
 *
 * 单文件覆盖写：wx.env.USER_DATA_PATH/manager-config.json
 * - 位于小程序私有目录，可持久保存、跨启动读取；用户手机文件管理器不可见。
 * - 导入/导出不再走剪贴板，避免微信强制弹出的「读取了你的剪贴板内容」系统提示。
 * - 只提供纯文件读写，配置序列化/校验仍由 storage 负责。
 */

'use strict';

const FILE_NAME = 'manager-config.json';

function filePath() {
  const env = (typeof wx !== 'undefined' && wx.env) ? wx.env : {};
  const dir = env.USER_DATA_PATH || '';
  return dir ? dir + '/' + FILE_NAME : '';
}

function getFS() {
  if (typeof wx === 'undefined' || typeof wx.getFileSystemManager !== 'function') return null;
  try {
    return wx.getFileSystemManager();
  } catch (e) {
    return null;
  }
}

function errText(e) {
  return (e && (e.errMsg || e.message)) || '未知错误';
}

function write(text) {
  const path = filePath();
  const fs = getFS();
  if (!path || !fs || typeof fs.writeFileSync !== 'function') {
    return { ok: false, error: '当前环境不支持写入本地配置文件' };
  }
  try {
    fs.writeFileSync(path, String(text || ''), 'utf8');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: '配置导出失败：' + errText(e) };
  }
}

function read() {
  const path = filePath();
  const fs = getFS();
  if (!path || !fs || typeof fs.readFileSync !== 'function') {
    return { ok: false, error: '当前环境不支持读取本地配置文件' };
  }
  try {
    if (typeof fs.accessSync === 'function') fs.accessSync(path);
  } catch (e) {
    return { ok: false, error: '未找到本地配置，请先在主题设置中点「导出配置」，再回来导入。' };
  }
  try {
    const text = fs.readFileSync(path, 'utf8');
    return { ok: true, text: String(text || '') };
  } catch (e) {
    return { ok: false, error: '配置读取失败：' + errText(e) };
  }
}

module.exports = {
  FILE_NAME: FILE_NAME,
  filePath: filePath,
  write: write,
  read: read
};
