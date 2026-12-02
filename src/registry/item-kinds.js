/**
 * 图标类型注册表（阶段二）
 *
 * 每个 kind 提供：label / defaults / validate / fields / canDelete / creatable。
 * miniapp / system / folder 首期实现；阶段四 4.1 补全 article 的
 * 字段元数据与 launch（微信官方 API 直接跳转）；widget 仍为空壳。
 * 未注册 kind 由 launcher 兜底，不白屏。
 *
 * 注意：本注册表不 require app-item，避免循环依赖；launch 只调 wx API 与 page 回调。
 */

const HANDLERS = {
  miniapp: {
    id: 'miniapp',
    label: '小程序',
    canDelete: true,
    creatable: true,
    defaults: function () {
      return {
        type: 'app', name: '', link: '', icon: '',
        glyph: '应', from: '#A9C6B4', to: '#779F85', demo: true
      };
    },
    validate: function (item) {
      if (!(item.name || '').trim()) return { ok: false, error: '名称不能为空' };
      if (!(item.link || '').trim()) return { ok: false, error: '小程序链接不能为空' };
      return { ok: true };
    },
    // 阶段二字段区仍用现有写死控件，fields 先留元数据供阶段四扩展
    fields: []
  },

  system: {
    id: 'system',
    label: '系统功能',
    canDelete: false,
    defaults: function () {
      return {
        type: 'app', name: '设置', icon: '/assets/icons/settings.png',
        glyph: '⚙', from: '#C2C6C9', to: '#949A9F', system: true
      };
    },
    validate: function () { return { ok: true }; },
    fields: []
  },

  folder: {
    id: 'folder',
    label: '文件夹',
    canDelete: true,
    defaults: function () {
      return { type: 'folder', name: '文件夹', children: [] };
    },
    validate: function () { return { ok: true }; },
    fields: []
  },

  article: {
    id: 'article',
    label: '文章',
    canDelete: true,
    creatable: true,
    defaults: function () {
      return { type: 'app', name: '', icon: '', glyph: '文', from: '#A6BBD0', to: '#718FA8', url: '' };
    },
    validate: function (item) {
      if (!(item.name || '').trim()) return { ok: false, error: '名称不能为空' };
      if (!(item.url || '').trim()) return { ok: false, error: '文章链接不能为空' };
      return { ok: true };
    },
    fields: [{
      key: 'url',
      label: '文章链接（mp.weixin.qq.com/s/...）',
      placeholder: '粘贴公众号文章链接',
      type: 'custom',
      help: '如何找到文章链接？',
      steps: [
        '1 · 在微信里打开目标公众号文章。',
        '2 · 点右上角「···」，在菜单里找到「复制链接」并点击。',
        '3 · 回到这里点「粘贴」，再点「完成」保存。'
      ]
    }],
    // 微信官方接口：基础库 3.4.8 起，可打开任意公众号文章
    launch: function (item, page) {
      const url = (item.url || item.link || (item.data && item.data.url) || '').trim();
      if (!url) {
        wx.showModal({ title: '未配置文章', content: '编辑该图标，填写公众号文章链接后再点击。', showCancel: false });
        return;
      }
      if (typeof wx.openOfficialAccountArticle !== 'function') {
        wx.showModal({ title: '暂不支持', content: '当前微信版本不支持直接打开公众号文章，请升级微信后重试。', showCancel: false });
        return;
      }
      wx.openOfficialAccountArticle({
        url: url,
        success: function (res) {
          if (res && res.cancel) return;
          if (page && typeof page._touchRecent === 'function') page._touchRecent(item.id);
        },
        fail: function (err) {
          wx.showModal({
            title: '打开失败：' + (item.name || '文章'),
            content: '请确认链接是有效的公众号文章地址。' + (err && err.errMsg ? err.errMsg : ''),
            showCancel: false
          });
        }
      });
    }
  },

  widget: {
    id: 'widget',
    label: '组件',
    canDelete: true,
    defaults: function () {
      return { type: 'app', name: '', glyph: '件', from: '#C2C6C9', to: '#949A9F' };
    },
    // 组件可无 launch：由 launcher 友好提示，不白屏
    validate: function () { return { ok: true }; },
    fields: []
  },

  // 定时器：已升级为系统功能图标，由 registry/system-features.js 管理。
  // 此处保留 kind 声明仅为兼容旧数据中残留的 timer 图标（归一化时会被清掉重建）；
  // 不再 creatable、不再提供 launch（行为统一走系统功能注册表）。
  timer: {
    id: 'timer',
    label: '极简定时',
    canDelete: false,
    defaults: function () {
      return {
        type: 'app', name: '极简定时', icon: '/assets/icons/clock.jpg',
        glyph: '钟', from: '#C2C6C9', to: '#949A9F', system: true
      };
    },
    validate: function () { return { ok: true }; },
    fields: []
  }
};

function get(kind) {
  return HANDLERS[kind] || null;
}

function has(kind) {
  return Object.prototype.hasOwnProperty.call(HANDLERS, kind);
}

function all() {
  return Object.keys(HANDLERS).map(function (k) { return HANDLERS[k]; });
}

module.exports = {
  HANDLERS: HANDLERS,
  get: get,
  has: has,
  all: all
};
