/**
 * 数据层占位图标一次性清理（R2.5）
 *
 * 背景：重构起点 utils/apps.js 的 APPS 里有 8 个 demo:true + 假 AppID 的占位图标，
 * 老版本首次安装时铺进了用户桌面；R2 已把源码清单删除，但真机已有数据仍在。
 * 本模块只做「严格匹配 + 一次性」清理，不碰任何其他图标。
 *
 * 保护规则（任一成立即保留，绝不删）：
 *   - id 不在 8 个弃用 id 清单里
 *   - 系统功能图标（注册表判定）或 item.system === true
 *   - 文件夹本身
 *   - 用户改过 name（与出厂占位名不一致）
 *   - 已有可跳转目标：短链，或真实 16 位 AppID（非 wx000000000000000X）
 *
 * 纯函数：不读写 storage、不弹 UI。删除由 storage.loadState 在落盘前执行；
 * 删除前由 storage.autoSnapshot 自动留一份快照（设置→恢复可还原），
 * 并写一次性标记 state.features['placeholder-cleanup'].done 防止重复清理。
 */
'use strict';

const pageModel = require('../model/page.js');
const systemFeatures = require('../registry/system-features.js');

const CLEANUP_KEY = 'placeholder-cleanup';

// 取自重构起点 tag refactor-r-start 的 src/utils/apps.js APPS 清单
// （qqmusic / music 是有效真实链接、settings 是系统图标，均不在清理范围）
const STALE = {
  read: '微信读书',
  video: '腾讯视频',
  ledger: '记账本',
  note: '便签',
  calendar: '日历',
  calc: '计算器',
  weather: '天气',
  album: '相册'
};

const APPID_RE = /^wx[0-9a-f]{16}$/i;
const FAKE_APPID_RE = /^wx0{8,}/i;

// 扁平镜像字段优先，权威 data 兜底（老数据可能只有其中一处有值）
function field(it, key) {
  const flat = it && typeof it[key] === 'string' ? it[key] : '';
  const deep = it && it.data && typeof it.data[key] === 'string' ? it.data[key] : '';
  return (flat || deep || '').trim();
}

function hasRealTarget(it) {
  const link = field(it, 'link');
  const appid = field(it, 'appid');
  if (link && !APPID_RE.test(link)) return true;                                  // 短链
  if (link && APPID_RE.test(link) && !FAKE_APPID_RE.test(link)) return true;      // link 里填了真实 AppID
  if (appid && APPID_RE.test(appid) && !FAKE_APPID_RE.test(appid)) return true;   // 真实 AppID 兜底
  return false;
}

function isStale(it) {
  if (!it || !it.id) return false;
  if (it.type === 'folder') return false;
  if (it.system === true || systemFeatures.isSystem(it.id)) return false;
  const name = STALE[it.id];
  if (!name) return false;
  if (typeof it.name !== 'string' || it.name.trim() !== name) return false;
  return !hasRealTarget(it);
}

// 遍历全部图标（桌面顶层 + 文件夹 children + Dock）
function walk(state, visit) {
  (state.pages || []).forEach(function (page) {
    const items = pageModel.itemsOf(page);
    if (!Array.isArray(items)) return;
    items.forEach(function (it) {
      visit(it);
      if (it && it.type === 'folder' && Array.isArray(it.children)) {
        it.children.forEach(visit);
      }
    });
  });
  (state.dock || []).forEach(visit);
}

/** 纯查询：返回待删 id（去重），不改动 state。 */
function findStale(state) {
  const ids = [];
  walk(state, function (it) {
    if (isStale(it) && ids.indexOf(it.id) === -1) ids.push(it.id);
  });
  return ids;
}

/** 原地删除，返回 { state, removed }。被清空的文件夹一并移除，不删空页（不重排桌面）。 */
function apply(state) {
  const removed = [];
  (state.pages || []).forEach(function (page) {
    const items = pageModel.itemsOf(page);
    if (!Array.isArray(items)) return;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (isStale(it)) {
        removed.push(it.id);
        items.splice(i, 1);
        continue;
      }
      if (it && it.type === 'folder' && Array.isArray(it.children)) {
        for (let j = it.children.length - 1; j >= 0; j--) {
          if (isStale(it.children[j])) {
            removed.push(it.children[j].id);
            it.children.splice(j, 1);
          }
        }
        if (!it.children.length) items.splice(i, 1);
      }
    }
  });
  if (Array.isArray(state.dock)) {
    for (let i = state.dock.length - 1; i >= 0; i--) {
      if (isStale(state.dock[i])) {
        removed.push(state.dock[i].id);
        state.dock.splice(i, 1);
      }
    }
  }
  return { state: state, removed: removed };
}

function isDone(state) {
  return !!(state && state.features && state.features[CLEANUP_KEY] &&
    state.features[CLEANUP_KEY].done === true);
}

function markDone(state, removed) {
  state.features = state.features || {};
  state.features[CLEANUP_KEY] = {
    done: true,
    removed: Array.isArray(removed) ? removed : [],
    at: Date.now()
  };
  return state;
}

module.exports = {
  CLEANUP_KEY: CLEANUP_KEY,
  STALE_IDS: Object.keys(STALE),
  isStale: isStale,
  findStale: findStale,
  apply: apply,
  isDone: isDone,
  markDone: markDone
};
