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
const layoutImport = require('../services/layout-import.js');
const pay = require('../modules/pay/index.js');

const UNLOCK_SCOPE = 'layout-tools';

// 通用确认面板统一填参：默认双按钮。单按钮场景（未解锁提示）显式覆盖，
// 每次重设两组按钮开关，避免上一次参数残留（如 locked 之后开重置面板少了取消键）。
function fillConfirm(page, opts) {
  const o = opts || {};
  page.setData({
    confirmPanel: true,
    confirmKind: o.kind || '',
    confirmTitle: o.title || '',
    confirmContent: o.content || '',
    confirmOkText: o.okText || '确认',
    confirmCancelText: o.cancelText || '取消',
    confirmShowConfirm: o.showConfirm !== false,
    confirmShowCancel: o.showCancel !== false,
    confirmDanger: o.danger === true
  });
}

// 未解锁提示：复用页面通用确认面板（confirm-sheet）单按钮形态，不另写弹窗；
// 无页面上下文（测试 / 非页面调用）退回系统弹窗，保持原有可调用性。
function showLocked(page) {
  if (page && typeof page.setData === 'function') {
    fillConfirm(page, {
      kind: 'locked',
      title: '未解锁',
      content: '恢复与导入功能暂未开放，请联系管理员开通。',
      okText: '知道了',
      showCancel: false
    });
    return;
  }
  wx.showModal({
    title: '未解锁',
    content: '恢复与导入功能暂未开放，请联系管理员开通。',
    showCancel: false
  });
}

// 入口同步预检（零网络、不丢点击态）：
//   - 闸门关闭（默认）→ 放行，行为与改造前一致；
//   - 闸门开启、本机有权益记录（含超期待续期）→ 放行，交给末尾 async 判定续期；
//   - 闸门开启、本机没有任何记录 → 判为未解锁，直接拦在入口：不打开备份列表、不弹选文件框。
// 只读本机标记不联网：导入入口必须保留点击态才能调用 wx.chooseMessageFile，
// 若先走异步云端判定，点击态会丢，选文件框可能唤不起来。
function entryLocked() {
  let enabled = false;
  try { enabled = pay.isGateEnabled(); } catch (e) { return false; } // 闸门自身异常 → 不拦
  if (!enabled) return false;
  try {
    if (pay.memberState.get(UNLOCK_SCOPE)) return false;
  } catch (e) { return false; }
  return true;
}

// 解锁闸门（末尾兜底，防御深层调用绕过入口预检）：
//   - gate 未启用（默认）→ 同步直接执行 run，零网络、零异步、零弹窗，行为与改造前逐字一致。
//   - gate 已启用 → 走 pay.requireUnlock 异步判定，异常兜底放行，绝不误伤本机功能。
// 需要 page 只为在未解锁时用页面滑窗提示（与入口预检同一套 UI）。
function guardedAction(page, run) {
  let enabled = false;
  try { enabled = pay.isGateEnabled(); } catch (e) { enabled = false; }
  if (!enabled) { run(); return; } // 同步快路径：保持原同步语义

  pay.requireUnlock(UNLOCK_SCOPE, {
    onLocked: function () {
      showLocked(page);
      return false;
    }
  }).then(function (allowed) {
    if (allowed) run();
  }).catch(function () {
    run(); // 闸门自身异常 → 兜底放行，保证本机功能可用
  });
}

const MAX_SNAPSHOTS = 5;
const ACTION_SHEET_LIMIT = 6; // wx.showActionSheet 上限
const MAX_IMPORT_BYTES = 10 * 1024 * 1024; // 导入文件上限 10MB（含 base64 图标）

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

// 备份标签时间统一为 YYYY-MM-DD HH:mm:ss（半角冒号）：手动备份、导入前自动备份同格式
function formatTime(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

// 导出文件名：wedeskbackup-YYMMDDhhmmss（本地时间，不带扩展名）
const EXPORT_NAME_PREFIX = 'wedeskbackup-';
const EXPORT_NAME_MAX = 60;

function defaultExportName(now) {
  const d = new Date(typeof now === 'number' ? now : Date.now());
  return EXPORT_NAME_PREFIX + String(d.getFullYear()).slice(2) + pad(d.getMonth() + 1) +
    pad(d.getDate()) + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}

// 用户自定义名：去掉路径/非法字符与尾部 .json，空名回退默认，过长截断
function normalizeExportName(raw, now) {
  const fallback = defaultExportName(now);
  let name = typeof raw === 'string' ? raw.replace(/[\\/:*?"<>|]/g, '').trim() : '';
  name = name.replace(/\.json$/i, '').trim();
  if (!name) return fallback;
  return name.slice(0, EXPORT_NAME_MAX);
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
// 第三参 labelText 仅用于导入前自动备份：在完整日期后追加「导入前自动备份的布局」；手动备份只有完整日期
function addSnapshot(state, now, labelText) {
  const ts = typeof now === 'number' ? now : Date.now();
  const list = normalize(backupState(state).snapshots);
  const entry = {
    id: 'bk_' + ts + '_' + Math.random().toString(36).slice(2, 6),
    time: ts,
    label: labelText ? formatTime(ts) + ' ' + labelText : formatTime(ts),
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
    title: '已循环覆盖备份(' + nextBackup.snapshots.length + '/' + MAX_SNAPSHOTS + ')',
    icon: 'success'
  });
}

// 恢复选择：原生 actionSheet 无法统一外观，改用通用底部面板。
// 保存待选列表（面板选中后才二次确认）；无页面上下文时保留原生菜单兜底，供测试/非页面调用。
let pendingRestore = null;
let pendingRestoreConfirm = null;

function restoreItemLabel(s) {
  return /布局$/.test(s.label) ? s.label : s.label + '的布局';
}

// 恢复二次确认：真实页面走通用 confirm-sheet，无页面上下文保留原生菜单兜底
function confirmRestore(page, entry, list) {
  if (!entry) return;
  const text = '将用「' + entry.label + '」的备份替换当前全部桌面、程序坞与设置（备份列表本身保留）。确定继续吗？';
  if (!page || typeof page.setData !== 'function') {
    wx.showModal({
      title: '恢复备份',
      content: text,
      confirmText: '恢复',
      cancelText: '取消',
      success: function (confirm) {
        if (!confirm.confirm) return;
        guardedAction(page, function () { applyRestore(page, entry, list); });
      }
    });
    return;
  }
  pendingRestoreConfirm = { page: page, entry: entry, list: list };
  fillConfirm(page, {
    kind: 'restore',
    title: '恢复备份',
    content: text,
    okText: '恢复'
  });
}

// 关闭通用确认面板（取消 / 点遮罩共用），同时清掉各场景暂存的数据
function closeConfirmPanel(page) {
  pendingRestoreConfirm = null;
  if (page) page._confirmHandler = null;
  if (page && typeof page.setData === 'function') {
    page.setData({ confirmPanel: false, confirmKind: '' });
  }
}

// 重置场景：填通用确认面板参数（标题居中、正文左对齐由 confirm-sheet 组件负责）
function openResetConfirm(page) {
  if (!page || typeof page.setData !== 'function') return;
  fillConfirm(page, {
    kind: 'reset',
    title: '重置',
    content: '将按出厂配置重建全部桌面与程序坞，当前布局会被替换。重置前会自动备份，可在「恢复」中回退。确定继续吗？',
    okText: '重置'
  });
}

// 重置执行：原 resetConfirm 内部逻辑，执行链仍是 storage.resetToManifest
function performReset(page) {
  if (page && typeof page.setData === 'function') page.setData({ confirmPanel: false, confirmKind: '' });
  // R2：出厂配置 reset 全量重建；storage.resetToManifest 重建前自动留一份备份快照
  const state = page && page._state ? page._state : storage.loadState();
  const saved = storage.resetToManifest(state);
  if (!saved) {
    wx.showToast({ title: '出厂配置有误，已取消', icon: 'none' });
    return;
  }
  if (page) {
    if (typeof page.setData === 'function') page.setData({ editing: false, folderEditing: false });
    if (typeof page.reloadFromStorage === 'function') page.reloadFromStorage();
  }
}

function doRestore(page) {
  if (entryLocked()) { showLocked(page); return; } // 点「恢复」即拦：不打开备份列表
  const state = page && page._state ? page._state : storage.loadState();
  const list = normalize(backupState(state).snapshots);
  if (!list.length) {
    wx.showModal({ title: '暂无备份', content: '请先点「备份当前布局」保存一份快照。', showCancel: false });
    return;
  }
  const items = list.slice(0, ACTION_SHEET_LIMIT).map(restoreItemLabel);
  if (!page || typeof page.setData !== 'function') {
    wx.showActionSheet({
      itemList: items,
      success: function (res) {
        if (typeof res.tapIndex !== 'number') return;
        confirmRestore(page, list[res.tapIndex], list);
      },
      fail: function () {} // 用户取消选择，静默
    });
    return;
  }
  pendingRestore = { page: page, list: list };
  page.setData({ restorePanel: true, restoreItems: items });
}

function closeRestorePanel(page) {
  pendingRestore = null;
  if (page && typeof page.setData === 'function') page.setData({ restorePanel: false });
}

function pickRestore(page, index) {
  const ctx = pendingRestore;
  pendingRestore = null;
  if (page && typeof page.setData === 'function') page.setData({ restorePanel: false });
  if (!ctx || typeof index !== 'number') return;
  confirmRestore(ctx.page || page, ctx.list[index], ctx.list);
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
 * 桌面名称、页 key、Dock、文件夹 children、图标 link/style/id 全部原样保留。
 * assets（可选）：{ wxfile路径: base64 }，写入顶层 customIcons，供人工转换工具还原为项目内图标。
 * 旧版 importState 只读取 payload.state，会自然忽略 customIcons，完全兼容。
 */
function buildExportText(state, assets) {
  const payload = JSON.parse(snapshotText(state));
  if (assets && Object.keys(assets).length) payload.customIcons = assets;
  return JSON.stringify(payload);
}

// 导出方式：页面 checkbox 的两个值经此归一化。无 targets 时保持历史行为（只分享），
// 避免直接调用 hidden action 的旧代码被意外改成收藏。
function normalizeExportTargets(targets) {
  return {
    share: !targets || targets.share !== false,
    favorite: !!(targets && targets.favorite === true)
  };
}

// 导出文件名滑出菜单：由 hidden action 驱动，页面只负责 setData；默认名每次点导出按当前时间生成。
// 两个导出方式默认都勾选：分享维持原有行为，收藏是新增能力。
function openExportPanel(page) {
  if (!page || typeof page.setData !== 'function') { doExport(page); return; }
  page.setData({
    exportPanel: true,
    exportName: defaultExportName(Date.now()),
    exportShareChat: true,
    exportSaveFavorite: true,
    exportTargetsValid: true
  });
}

function closeExportPanel(page) {
  if (page && typeof page.setData === 'function') page.setData({ exportPanel: false });
}

// 确认：读取输入框与勾选 → 至少选一种方式 → 收起滑出菜单 → 在点击调用栈内同步执行。
function confirmExport(page) {
  const data = page && page.data ? page.data : {};
  const targets = normalizeExportTargets({
    share: data.exportShareChat,
    favorite: data.exportSaveFavorite
  });
  if (!targets.share && !targets.favorite) {
    wx.showToast({ title: '请至少选择一种方式', icon: 'none' });
    return; // 面板保持打开，用户可重新勾选
  }
  closeExportPanel(page);
  doExport(page, data.exportName, targets);
}

// 键盘「完成」：微信要求 shareFileMessage 必须来自 tap 点击态，confirm 事件不满足；
// 因此只收起键盘并提示点面板「确认」，不写文件、不转发，避免误弹「转发未成功」。
function finishExportInput() {
  if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard({ fail: function () {} });
  wx.showToast({ title: '请点「确认」导出', icon: 'none' });
}

// 设置面板「分享」：命名确认后同步写本地文件，并在同一次点击的宏任务内调用
// wx.addFileToFavorites（静默收藏）与 wx.shareFileMessage（弹已有聊天选择面板）。
// 两者都要求点击态，不能放进 setTimeout 或真实异步回调后再调用。
function doExport(page, customName, targets) {
  const selected = normalizeExportTargets(targets);
  let share = selected.share;
  const favorite = selected.favorite;
  if (!share && !favorite) return;

  if (share && typeof wx.shareFileMessage !== 'function') {
    wx.showModal({ title: '暂不支持', content: '当前微信版本不支持转发文件，请升级微信后重试。', showCancel: false });
    if (!favorite) return;
    share = false; // 分享不可用时仍尽力完成收藏
  }
  const dir = wx.env && wx.env.USER_DATA_PATH;
  if (!dir) {
    wx.showModal({ title: '导出失败', content: '无法获取本地文件目录，请重试。', showCancel: false });
    return;
  }
  const state = page && page._state ? page._state : storage.loadState();
  const assets = readCustomIcons(state);
  const text = buildExportText(state, assets);
  const fileName = normalizeExportName(customName) + '.json';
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

  // 两个系统动作各自独立成功/失败；用状态闩汇总结果，避免 toast 互相覆盖。
  let favoriteStatus = favorite ? 'pending' : 'skip';
  let favoriteMsg = '';
  let shareStatus = share ? 'pending' : 'skip';

  function finish() {
    if (favoriteStatus === 'pending' || shareStatus === 'pending') return;
    const n = Object.keys(assets).length;
    const sharedOk = shareStatus === 'success';
    const favoriteOk = favoriteStatus === 'success';
    const sharedText = n ? '已导出（含' + n + '张图标）' : '已导出到聊天';

    if (shareStatus === 'skip') {
      if (favoriteOk) wx.showToast({ title: '已备份到微信收藏', icon: 'success' });
      else if (favoriteStatus === 'fail') {
        wx.showModal({ title: '备份失败', content: '备份到微信收藏未成功：' + favoriteMsg, showCancel: false });
      }
      return;
    }
    if (shareStatus === 'cancel') {
      if (favoriteOk) wx.showToast({ title: '已备份到微信收藏', icon: 'success' });
      else if (favoriteStatus === 'fail') wx.showToast({ title: '备份到微信收藏未成功', icon: 'none' });
      return; // 用户取消聊天选择，分享侧静默
    }
    if (sharedOk && favoriteOk) {
      wx.showToast({ title: '已备份到微信收藏，' + sharedText, icon: 'success' });
      return;
    }
    if (sharedOk && favoriteStatus === 'fail') {
      wx.showToast({ title: '已导出到聊天，收藏未成功', icon: 'none' });
      return;
    }
    if (sharedOk) {
      wx.showToast({ title: sharedText, icon: 'success' });
      return;
    }
    if (favoriteOk) {
      wx.showModal({ title: '导出提示', content: '文件已备份到微信收藏，但转发未成功，请重试。', showCancel: false });
      return;
    }
    if (favoriteStatus === 'fail') {
      wx.showModal({ title: '导出提示', content: '文件已生成，但转发与备份到微信收藏均未成功，请重试。', showCancel: false });
      return;
    }
    wx.showModal({ title: '导出提示', content: '文件已生成，但转发未成功，请重试。', showCancel: false });
  }

  // 收藏无系统面板：先同步调用，再调已有的分享面板；两者都在本次 tap 宏任务内。
  if (favorite) {
    if (typeof wx.addFileToFavorites === 'function') {
      wx.addFileToFavorites({
        filePath: filePath,
        fileName: fileName,
        success: function () { favoriteStatus = 'success'; finish(); },
        fail: function (err) {
          favoriteStatus = 'fail';
          favoriteMsg = (err && err.errMsg) || '收藏失败';
          finish();
        }
      });
    } else {
      favoriteStatus = 'fail';
      favoriteMsg = '当前微信版本不支持备份到微信收藏';
    }
  }
  if (share) {
    wx.shareFileMessage({
      filePath: filePath,
      fileName: fileName,
      success: function () { shareStatus = 'success'; finish(); },
      fail: function (err) {
        const msg = (err && err.errMsg) || '';
        shareStatus = msg.indexOf('cancel') > -1 ? 'cancel' : 'fail';
        finish();
      }
    });
  }
  finish(); // 处理同步回调或能力缺失
}

// ---------- 微信文件导入（阶段 2）----------

// 从聊天选 JSON 文件并异步读成文本；取消静默、超限/失败明确提示。
// 只做 IO，回调把文本交给上层；不构造快照、不落盘。
function pickAndReadFile(cb) {
  if (typeof wx.chooseMessageFile !== 'function') {
    wx.showModal({ title: '暂不支持', content: '当前微信版本不支持从聊天选择文件，请升级微信后重试。', showCancel: false });
    return;
  }
  wx.chooseMessageFile({
    count: 1,
    type: 'file',
    extension: ['json'],
    success: function (res) {
      const file = res && res.tempFiles && res.tempFiles[0];
      if (!file) return;
      if (typeof file.size === 'number' && file.size > MAX_IMPORT_BYTES) {
        wx.showModal({ title: '文件过大', content: '文件超过 10MB，无法导入。', showCancel: false });
        return;
      }
      const fm = wx.getFileSystemManager ? wx.getFileSystemManager() : null;
      if (!fm || typeof fm.readFile !== 'function') {
        wx.showModal({ title: '读取失败', content: '文件系统不可用，请重试。', showCancel: false });
        return;
      }
      fm.readFile({
        filePath: file.path,
        encoding: 'utf8',
        success: function (r) { cb(String((r && r.data) || '')); },
        fail: function () {
          wx.showModal({ title: '读取失败', content: '读取文件失败，请重试。', showCancel: false });
        }
      });
    },
    fail: function () {} // 用户取消选文件，静默
  });
}

// 模式选择：原生 actionSheet 无法在选项上方插说明文字，改用通用底部面板。
// 选中「增量导入 / 覆盖导入」后直接回调执行，不再二次确认；取消静默。
let pendingImportMode = null;

function selectMode(page, cb) {
  const done = typeof cb === 'function' ? cb : null;
  // 无页面上下文时保留原生菜单兜底，供测试/非页面调用，不改变外部契约
  if (!page || typeof page.setData !== 'function') {
    wx.showActionSheet({
      itemList: ['增量导入', '覆盖导入'],
      success: function (res) {
        if (typeof res.tapIndex !== 'number' || !done) return;
        done(res.tapIndex === 0 ? 'incremental' : 'overwrite');
      },
      fail: function () {}
    });
    return;
  }
  pendingImportMode = done;
  page.setData({ importPanel: true });
}

function closeImportPanel(page) {
  pendingImportMode = null;
  if (page && typeof page.setData === 'function') page.setData({ importPanel: false });
}

function chooseImportMode(page, mode) {
  const done = pendingImportMode;
  pendingImportMode = null;
  if (page && typeof page.setData === 'function') page.setData({ importPanel: false });
  if (done) done(mode);
}

// 写回自定义图标：必须全部成功才落盘 state（失败已 modal 提示，返回 false）。
function writeImportImages(writes) {
  if (!writes || !writes.length) return true;
  const fm = wx.getFileSystemManager ? wx.getFileSystemManager() : null;
  if (!fm || typeof fm.writeFileSync !== 'function') {
    wx.showModal({ title: '导入失败', content: '文件系统不可用，已保留原有数据。', showCancel: false });
    return false;
  }
  for (let i = 0; i < writes.length; i++) {
    try {
      fm.writeFileSync(writes[i].path, writes[i].base64, 'base64');
    } catch (e) {
      wx.showModal({ title: '导入失败', content: '写入自定义图标失败，已保留原有数据。', showCancel: false });
      return false;
    }
  }
  return true;
}

/**
 * 数据合并与落盘（阶段 2 核心）。current 为操作前的权威 state（不修改）。
 * - 工作副本 clone：mergeIncremental 原地改副本，失败时 page._state 不被污染
 * - 快照在 merge 前基于操作前 state 构造，并入最终落盘 state 的 features.backup
 * - addSnapshot 内部已保留本机原有 snapshots 列表（去重截断 5 条）
 * - 增量只重映射 added 图标；覆盖全量重映射
 */
function applyImport(page, current, mode, parsed) {
  const working = clone(current);
  const nextBackup = addSnapshot(working, undefined, '导入前自动备份的布局'); // 必须在 merge 前：merge 会原地改 working
  let result = { added: [], skipped: [], createdFolders: [], renamed: [] };
  let finalState = parsed.state;
  if (mode === 'overwrite') {
    finalState = clone(parsed.state);
  } else {
    result = layoutImport.mergeIncremental(working, parsed.state);
    finalState = result.state;
  }
  // 新快照 + 本机原有备份历史并入最终落盘 state
  finalState.features = finalState.features || {};
  finalState.features.backup = { snapshots: clone(nextBackup.snapshots) };
  // 路径重映射：增量只写新图标图片；覆盖写全部
  const only = mode === 'incremental' ? result.added : null;
  const remapped = layoutImport.remapIconPaths(finalState, parsed.customIcons, only);
  if (!writeImportImages(remapped.writes)) return null; // 写图失败：不落盘
  const saved = persist(page, remapped.state);
  if (page && typeof page.reloadFromStorage === 'function') page.reloadFromStorage();
  showImportResult(mode, result);
  return { state: saved, result: result, writes: remapped.writes };
}

function showImportResult(mode, result) {
  if (mode === 'overwrite') {
    wx.showToast({ title: '已覆盖导入', icon: 'success' });
    return;
  }
  const n = result.added.length;
  const m = result.renamed.length;
  wx.showToast({
    title: '已导入' + n + '项' + (m ? '（' + m + '项改名）' : ''),
    icon: 'success'
  });
}

// 编排：选择/读取 → 解析校验 → 模式选择 → 直接合并落盘。取消静默、失败明确提示。
function doImport(page) {
  if (entryLocked()) { showLocked(page); return; } // 点「导入」即拦：不弹选文件框
  pickAndReadFile(function (text) {
    // 传入已应用上架目录的当前策略：导入落盘前就按云端上架状态归一化，
    // 不先把已下架图标写进去、再靠 reload 二次删除。
    const parsed = layoutImport.parseImportText(text, storage.currentSystemPolicy());
    if (!parsed.ok) {
      wx.showModal({ title: '导入失败', content: parsed.error, showCancel: false });
      return;
    }
    selectMode(page, function (mode) {
      const current = page && page._state ? page._state : storage.loadState();
      guardedAction(page, function () { applyImport(page, current, mode, parsed); });
    });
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
    // 恢复出厂入口：滑出通用确认面板（storage.resetToManifest 重建前自动留快照）
    id: 'factoryReset',
    title: '重置',
    run: openResetConfirm
  },
  {
    // 通用确认面板：重置场景填参（页面只接线，执行仍在本 feature 内）
    id: 'resetOpen',
    title: '重置确认打开',
    hidden: true,
    run: openResetConfirm
  },
  {
    // 重置执行：保留原 id，执行链仍是 storage.resetToManifest
    id: 'resetConfirm',
    title: '重置确认执行',
    hidden: true,
    run: performReset
  },
  {
    id: 'resetCancel',
    title: '重置确认取消',
    hidden: true,
    run: closeConfirmPanel
  },
  {
    // 通用确认面板「确认」：按 confirmKind 分发到三个业务，页面只需一行接线
    id: 'confirmOk',
    title: '确认面板确认',
    hidden: true,
    run: function (page) {
      const kind = page && page.data ? page.data.confirmKind : '';
      // 未解锁提示是单按钮面板：点「知道了」只收起，不触发任何动作
      if (kind === 'locked') {
        if (page && typeof page.setData === 'function') page.setData({ confirmPanel: false, confirmKind: '' });
        return;
      }
      if (kind === 'restore') {
        const ctx = pendingRestoreConfirm;
        pendingRestoreConfirm = null;
        if (page && typeof page.setData === 'function') page.setData({ confirmPanel: false, confirmKind: '' });
        if (ctx) guardedAction(ctx.page || page, function () { applyRestore(ctx.page || page, ctx.entry, ctx.list); });
        return;
      }
      if (kind === 'delete') {
        const handler = page && page._confirmHandler;
        if (page) page._confirmHandler = null;
        if (page && typeof page.setData === 'function') page.setData({ confirmPanel: false, confirmKind: '' });
        if (typeof handler === 'function') handler();
        return;
      }
      performReset(page); // 默认 reset
    }
  },
  {
    // 通用确认面板「取消」：点按钮与点遮罩走同一条链
    id: 'confirmCancel',
    title: '确认面板取消',
    hidden: true,
    run: closeConfirmPanel
  },
  {
    // 恢复备份列表面板：页面只传选中 index，列表与二次确认都在本 feature 内
    id: 'restorePick',
    title: '选择备份',
    hidden: true,
    run: function (page) {
      const index = page && page.data && typeof page.data.restorePickIndex === 'number'
        ? page.data.restorePickIndex : -1;
      pickRestore(page, index);
    }
  },
  {
    id: 'restoreCancel',
    title: '恢复选择取消',
    hidden: true,
    run: function (page) { closeRestorePanel(page); }
  },
  {
    // 导出完整桌面：先滑出文件名菜单（与导入模式菜单同款），确认后才写文件；hidden 不占 chip 位
    id: 'exportLayout',
    title: '导出',
    hidden: true,
    run: function (page) { openExportPanel(page); }
  },
  {
    // 导出文件名菜单确认 / 取消：供页面单行接线，不渲染成按钮
    id: 'exportConfirm',
    title: '导出确认',
    hidden: true,
    run: function (page) { confirmExport(page); }
  },
  {
    id: 'exportCancel',
    title: '导出取消',
    hidden: true,
    run: function (page) { closeExportPanel(page); }
  },
  {
    // 键盘「完成」：只收键盘 + 提示点确认，不触发转发（无 tap 点击态）
    id: 'exportDone',
    title: '导出输入完成',
    hidden: true,
    run: function () { finishExportInput(); }
  },
  {
    // 从聊天导入完整桌面：与导出同一行的「导入」chip 触发；hidden 不占备份恢复行 chip 位
    id: 'importLayout',
    title: '导入',
    hidden: true,
    run: function (page) { doImport(page); }
  },
  {
    // 导入模式面板：顶部说明「导入前会自动备份」，选中即执行；hidden 不占 chip 位
    id: 'importIncremental',
    title: '增量导入',
    hidden: true,
    run: function (page) { chooseImportMode(page, 'incremental'); }
  },
  {
    id: 'importOverwrite',
    title: '覆盖导入',
    hidden: true,
    run: function (page) { chooseImportMode(page, 'overwrite'); }
  },
  {
    id: 'importCancel',
    title: '导入模式取消',
    hidden: true,
    run: function (page) { closeImportPanel(page); }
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
  collectCustomIconPaths: collectCustomIconPaths,
  // 导出命名：纯函数 + hidden action 编排，供测试直接调用
  defaultExportName: defaultExportName,
  normalizeExportName: normalizeExportName,
  normalizeExportTargets: normalizeExportTargets,
  openExportPanel: openExportPanel,
  closeExportPanel: closeExportPanel,
  confirmExport: confirmExport,
  finishExportInput: finishExportInput,
  // 解锁闸门：入口同步预检 / 末尾异步兜底，供测试直接调用
  entryLocked: entryLocked,
  guardedAction: guardedAction,
  // 恢复/导入流水线：供测试直接调用的内部函数
  doRestore: doRestore,
  closeRestorePanel: closeRestorePanel,
  pickRestore: pickRestore,
  // 通用确认面板：填参/执行/关闭供测试直接调用
  openResetConfirm: openResetConfirm,
  performReset: performReset,
  closeConfirmPanel: closeConfirmPanel,
  // 导入流水线：供测试直接调用的内部函数（行为由 doImport 编排）
  doImport: doImport,
  pickAndReadFile: pickAndReadFile,
  selectMode: selectMode,
  closeImportPanel: closeImportPanel,
  chooseImportMode: chooseImportMode,
  applyImport: applyImport,
  writeImportImages: writeImportImages,
  MAX_IMPORT_BYTES: MAX_IMPORT_BYTES
};
