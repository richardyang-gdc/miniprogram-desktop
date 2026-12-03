/**
 * 多份本地快照备份 Feature（阶段四 4.3）
 *
 * 数据写入 state.features.backup = { snapshots: [{ id, time, label, text }] }，
 * 最多 MAX_SNAPSHOTS 条。快照文本用 storage.exportState 序列化整个 state，
 * 恢复走 storage.importState 校验链，二者均为 storage 内部序列化能力，与 UI 无关。
 *
 * actions 提供「备份当前布局」「恢复备份」两个入口，由设置面板的
 * featureActions（wx:for）自动渲染，页面与 WXML 均不含功能-specific 分支。
 */

const storage = require('../services/storage.js');
const migrator = require('../services/migrator.js');

const MAX_SNAPSHOTS = 5;
const ACTION_SHEET_LIMIT = 6; // wx.showActionSheet 上限

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

// 规整快照列表：只保留合法条目、去重、截断到上限
function normalize(list) {
  if (!Array.isArray(list)) return [];
  const seen = {};
  const result = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || typeof s !== 'object' || typeof s.text !== 'string' || !s.id) continue;
    if (seen[s.id]) continue;
    seen[s.id] = true;
    result.push({
      id: s.id,
      time: Number(s.time) || 0,
      label: String(s.label || '备份'),
      text: s.text
    });
  }
  return result.slice(0, MAX_SNAPSHOTS);
}

function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatTime(ts) {
  const d = new Date(ts);
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function backupState(state) {
  return (state && state.features && state.features.backup) || { snapshots: [] };
}

// 生成快照文本时排除 backup 自身，避免快照互相嵌套导致体积膨胀
function snapshotText(state) {
  const plain = Object.assign({}, state, { features: Object.assign({}, state.features || {}) });
  delete plain.features.backup;
  return storage.exportState(plain);
}

// 纯函数：把当前 state 生成一条新快照，返回新的 backup 数据（最多 5 条）
function addSnapshot(state, now) {
  const ts = typeof now === 'number' ? now : Date.now();
  const list = normalize(backupState(state).snapshots);
  const entry = {
    id: 'bk_' + ts + '_' + Math.random().toString(36).slice(2, 6),
    time: ts,
    label: formatTime(ts),
    text: snapshotText(state)
  };
  list.unshift(entry);
  return { snapshots: list.slice(0, MAX_SNAPSHOTS) };
}

function persist(page, state) {
  const saved = storage.saveState(state);
  if (page) page._state = saved;
  return saved;
}

function doBackup(page) {
  const state = page && page._state ? page._state : storage.loadState();
  const nextBackup = addSnapshot(state);
  state.features = state.features || {};
  state.features.backup = nextBackup;
  persist(page, state);
  wx.showToast({
    title: '已备份（' + nextBackup.snapshots.length + '/' + MAX_SNAPSHOTS + '）',
    icon: 'success'
  });
}

function doRestore(page) {
  const state = page && page._state ? page._state : storage.loadState();
  const list = normalize(backupState(state).snapshots);
  if (!list.length) {
    wx.showModal({ title: '暂无备份', content: '请先点「备份当前布局」保存一份快照。', showCancel: false });
    return;
  }
  wx.showActionSheet({
    itemList: list.slice(0, ACTION_SHEET_LIMIT).map(function (s) { return s.label + '的布局'; }),
    success: function (res) {
      if (typeof res.tapIndex !== 'number') return;
      const entry = list[res.tapIndex];
      if (!entry) return;
      wx.showModal({
        title: '恢复备份',
        content: '将用 ' + entry.label + ' 的备份替换当前全部桌面、Dock 与设置（备份列表本身保留）。此操作不可撤销。',
        confirmText: '恢复',
        cancelText: '取消',
        success: function (confirm) {
          if (!confirm.confirm) return;
          applyRestore(page, entry, list);
        }
      });
    },
    fail: function () {} // 用户取消选择，静默
  });
}

function applyRestore(page, entry, currentList) {
  // 复用导入校验链：非法快照不破坏现有数据
  const result = storage.importState(entry.text, page && page._state ? page._state : null);
  if (!result.ok) {
    wx.showModal({ title: '恢复失败', content: result.error, showCancel: false });
    return;
  }
  // 恢复布局后保留原有备份列表，便于来回切换
  const restored = result.state;
  restored.features = restored.features || {};
  restored.features.backup = { snapshots: clone(currentList) };
  persist(page, restored);
  if (page && typeof page.reloadFromStorage === 'function') page.reloadFromStorage();
  wx.showToast({ title: '已恢复备份', icon: 'success' });
}

/**
 * 收集 state 里所有 wxfile:// 自定义图标路径（含文件夹子项与 Dock，去重）。
 * 这些图片只存在本机 USER_DATA_PATH，必须随导出文件一起带走，否则换机/重置后丢失。
 */
function collectCustomIconPaths(state) {
  const paths = [];
  const seen = {};
  function visit(item) {
    if (!item || typeof item !== 'object') return;
    const icon = typeof item.icon === 'string' ? item.icon : '';
    if (icon.indexOf('wxfile://') === 0 && !seen[icon]) {
      seen[icon] = true;
      paths.push(icon);
    }
    if (Array.isArray(item.children)) item.children.forEach(visit);
  }
  if (state && Array.isArray(state.pages)) {
    state.pages.forEach(function (p) {
      if (p && Array.isArray(p.items)) p.items.forEach(visit);
    });
  }
  if (state && Array.isArray(state.dock)) state.dock.forEach(visit);
  return paths;
}

// 把这些本机图片读成 base64；单张失败（文件已失效）只跳过，不阻断导出
function readCustomIcons(state) {
  const assets = {};
  const fm = typeof wx !== 'undefined' && wx.getFileSystemManager ? wx.getFileSystemManager() : null;
  if (!fm || typeof fm.readFileSync !== 'function') return assets;
  collectCustomIconPaths(state).forEach(function (p) {
    try {
      const data = fm.readFileSync(p, 'base64');
      if (typeof data === 'string' && data.length) assets[p] = data;
    } catch (e) {
      // 图片已失效（清理缓存等），跳过
    }
  });
  return assets;
}

/**
 * 导出完整桌面为本地文件（纯函数部分，便于测试）。
 * 与快照同规则：排除 features.backup 自身，避免备份快照互相嵌套导致文件膨胀；
 * 桌面名称、页 key、Dock、文件夹 children、图标 link/appid/style 全部原样保留。
 * assets（可选）：{ wxfile路径: base64 }，写入顶层 customIcons，供人工转换工具还原为项目内图标。
 * 旧版 importState 只读取 payload.state，会自然忽略 customIcons，完全兼容。
 */
function buildExportText(state, assets) {
  const payload = JSON.parse(snapshotText(state));
  if (assets && Object.keys(assets).length) payload.customIcons = assets;
  return JSON.stringify(payload);
}

// 设置面板最后一行「导出」：同步写本地文件后，在点击调用栈内转发到聊天/文件传输助手。
function doExport(page) {
  if (typeof wx.shareFileMessage !== 'function') {
    wx.showModal({ title: '暂不支持', content: '当前微信版本不支持转发文件，请升级微信后重试。', showCancel: false });
    return;
  }
  const dir = wx.env && wx.env.USER_DATA_PATH;
  if (!dir) {
    wx.showModal({ title: '导出失败', content: '无法获取本地文件目录，请重试。', showCancel: false });
    return;
  }
  const state = page && page._state ? page._state : storage.loadState();
  const assets = readCustomIcons(state);
  const text = buildExportText(state, assets);
  const fileName = 'desktop-layout-backup.json';
  const filePath = dir + '/' + fileName;
  try {
    wx.getFileSystemManager().writeFileSync(filePath, text, 'utf8');
  } catch (e) {
    wx.showModal({
      title: '导出失败',
      content: '写入本地文件失败：' + ((e && e.message) || '未知错误'),
      showCancel: false
    });
    return;
  }
  wx.shareFileMessage({
    filePath: filePath,
    fileName: fileName,
    success: function () {
      const n = Object.keys(assets).length;
      wx.showToast({ title: n ? '已导出（含' + n + '张图标）' : '已导出到聊天', icon: 'success' });
    },
    fail: function (err) {
      const msg = (err && err.errMsg) || '';
      if (msg.indexOf('cancel') > -1) return; // 用户取消选择聊天，静默
      wx.showModal({ title: '导出提示', content: '文件已生成，但转发未成功，请重试。', showCancel: false });
    }
  });
}

const actions = [
  {
    id: 'backupSave',
    title: '备份',
    run: function (page) { doBackup(page); }
  },
  {
    id: 'backupRestore',
    title: '恢复',
    run: function (page) { doRestore(page); }
  },
  {
    // 恢复出厂：复用页面已有的 resetLayout（storage.resetToManifest 重建前自动留快照）
    id: 'factoryReset',
    title: '重置',
    run: function (page) {
      if (page && typeof page.resetLayout === 'function') page.resetLayout();
    }
  },
  {
    // 导出完整桌面：设置面板最下方独立一行触发；hidden 使其不占用「备份恢复」行的 chip 位
    id: 'exportLayout',
    title: '导出',
    hidden: true,
    run: function (page) { doExport(page); }
  }
];

module.exports = {
  id: 'backup',
  title: '备份',
  order: 30,
  settingsRows: [],
  actions: actions,
  // 数据已在 saveState 时随 state.features 落盘；hook 只做防御性规整，不在此重复落盘
  hooks: {
    onStateLoad: function (state) {
      if (!state || !state.features) return;
      const b = state.features.backup;
      if (b && Array.isArray(b.snapshots)) b.snapshots = normalize(b.snapshots);
    }
  },
  // 供测试直接调用的纯函数
  MAX_SNAPSHOTS: MAX_SNAPSHOTS,
  normalize: normalize,
  addSnapshot: addSnapshot,
  backupState: backupState,
  buildExportText: buildExportText,
  collectCustomIconPaths: collectCustomIconPaths
};
