/**
 * 图标类型注册表（阶段二）
 *
 * 每个 kind 提供：label / defaults / validate / fields / canDelete。
 * miniapp / system / folder 首期实现；official / article / widget 先注册空壳，
 * 阶段四再补功能。未注册 kind 由 launcher 兜底，不白屏。
 *
 * 注意：本注册表只提供纯数据，不 require app-item，避免循环依赖。
 */

const HANDLERS = {
  miniapp: {
    id: 'miniapp',
    label: '小程序',
    canDelete: true,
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

  official: {
    id: 'official',
    label: '公众号',
    canDelete: true,
    defaults: function () {
      return { type: 'app', name: '', icon: '', glyph: '号', from: '#A9C6B4', to: '#779F85' };
    },
    validate: function () { return { ok: true }; },
    fields: [{ key: 'name', label: '名称', type: 'text' }]
  },

  article: {
    id: 'article',
    label: '文章',
    canDelete: true,
    defaults: function () {
      return { type: 'app', name: '', icon: '', glyph: '文', from: '#A6BBD0', to: '#718FA8' };
    },
    validate: function () { return { ok: true }; },
    fields: [{ key: 'name', label: '标题', type: 'text' }]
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
