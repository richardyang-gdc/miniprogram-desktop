/**
 * 图标类型注册表（阶段二）
 *
 * 每个 kind 提供：label / defaults / validate / fields / canDelete / creatable，
 * 以及激活管线所需的 capabilities / activate。
 *
 * capabilities 声明行为，由 icon-action 管线据此决定是否套跳转闸门：
 *   external      'miniProgram' | 'article' | 'webview' | null —— 会离开本小程序则自动套闸门
 *   needsTapState boolean —— 是否必须在同步 tap 栈调用
 *   trackRecent   boolean —— 成功后写最近使用
 *   editBehavior  'settings' | 'activate' —— 编辑态点击行为
 *
 * activate(item, ctx) 由管线调用，ctx 提供 page / editing / container /
 * launchMiniApp / touchRecent / clearTapDedup / endJump。
 *
 * 注意：本注册表不 require app-item / launcher，避免循环依赖；miniapp 的跳转
 * 由管线通过 ctx.launchMiniApp 注入。此文件只调 wx API 与 ctx 回调。
 */

const systemFeatures = require('./system-features.js');

const HANDLERS = {
  miniapp: {
    id: 'miniapp',
    label: '小程序',
    canDelete: true,
    creatable: true,
    capabilities: {
      external: 'miniProgram',
      needsTapState: true,
      trackRecent: true,
      editBehavior: 'settings'
    },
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
    fields: [],
    // 跨机导入判重键（唯一识别同一目标）：小程序只看短链，trim 后严格相等。
    // 带 kind 前缀避免与文章 url / 其他类型的值碰巧相同而误命中。
    importKey: function (item) {
      const flat = typeof item.link === 'string' ? item.link.trim() : '';
      const deep = item.data && typeof item.data.link === 'string' ? item.data.link.trim() : '';
      const link = flat || deep;
      return link ? 'miniapp:' + link : null;
    },
    // 阶段五：出厂配置的 kind 规则。manifest.js 只读此声明，不再硬编码 kind 分支。
    // 错误文案放在 handler 内，逐字保留 manifest.js 原文案（等价重构红线）。
    manifestRule: {
      allow: true,
      inFolder: true,
      hidden: false,
      hiddenError: function (index) {
        return 'icons[' + index + '] 小程序图标不支持 visible:false（不发布请直接删掉该行）';
      },
      normalize: function (it, h) {
        const link = typeof it.link === 'string' ? it.link.trim() : '';
        if (!link) return h.fail('icons[' + h.index + '] 小程序图标必须有 link');
        const invisible = h.requireVisible();
        if (invisible) return invisible;
        return {
          link: link,
          icon: typeof it.icon === 'string' ? it.icon : '',
          glyph: typeof it.glyph === 'string' ? it.glyph : '应',
          from: typeof it.from === 'string' ? it.from : '#A9C6B4',
          to: typeof it.to === 'string' ? it.to : '#779F85'
        };
      }
    },
    activate: function (item, ctx) {
      // 跳转在 launcher 内异步完成；闸门置位/解锁已在管线与 ctx.endJump 内接线。
      // 返回 launched：无论本地提示还是真实跳转，都由管线按 action 决定是否解锁。
      return ctx.launchMiniApp(item);
    }
  },

  system: {
    id: 'system',
    label: '系统功能',
    canDelete: false,
    capabilities: {
      external: null,
      needsTapState: false,
      trackRecent: false,
      editBehavior: 'activate',
      // 内置功能也参与连点闸门：本地操作很快结束，用短闸门自动解锁。
      // 与小程序/文章共用同一闸门，避免「内置↔外跳」混点时两次都响应。
      gateMs: 600
    },
    defaults: function () {
      return {
        type: 'app', name: '设置', icon: '/assets/icons/settings.png',
        glyph: '⚙', from: '#C2C6C9', to: '#949A9F', system: true
      };
    },
    validate: function () { return { ok: true }; },
    fields: [],
    // 跨机判重键：只用出厂固化 GUID（item.importId），不用本机 item.id。
    // 兜底按注册表 id 取固化值（兼容老数据导出时未写 importId 的情况），仍非本机 id。
    importKey: function (item) {
      let id = typeof item.importId === 'string' ? item.importId.trim() : '';
      if (!id) {
        const def = systemFeatures.get(item.id);
        id = def && typeof def.importId === 'string' ? def.importId : '';
      }
      return id ? 'system:' + id : null;
    },
    manifestRule: {
      allow: true,
      inFolder: false, // 系统功能不能放进文件夹（通用层按此拦截，文案逐字保留）
      hidden: true,    // 允许 visible:false（未发布功能撤回）；settings 例外在下方校验
      normalize: function (it, h) {
        if (h.systemFeatures.ids().indexOf(h.id) === -1) {
          return h.fail('icons[' + h.index + '] 系统功能 ' + h.id + ' 未在代码中注册，不能凭空新增');
        }
        if (h.id === 'settings' && h.placement.type === 'hidden') {
          return h.fail('settings 不允许隐藏（设置面板唯一入口）');
        }
        return { link: '' };
      }
    },
    activate: function (item, ctx) {
      const feature = systemFeatures.get(item.id);
      if (feature && typeof feature.launch === 'function') {
        feature.launch(ctx.page, item);
        return { action: 'system' };
      }
      return { action: 'ignored' };
    }
  },

  folder: {
    id: 'folder',
    label: '文件夹',
    canDelete: true,
    capabilities: {
      external: null,
      needsTapState: false,
      trackRecent: false,
      editBehavior: 'activate'
    },
    defaults: function () {
      return { type: 'folder', name: '文件夹', children: [] };
    },
    validate: function () { return { ok: true }; },
    fields: [],
    // 文件夹不参与图标判重：它只是落位容器，定位按「桌面 → 文件夹名」（见 3.3）。
    importKey: function () { return null; },
    manifestRule: {
      allow: true,
      inFolder: true, // 文件夹允许作为子项、可嵌套（与现状一致）
      hidden: false,
      hiddenError: function (index) {
        return 'icons[' + index + '] 文件夹不支持 visible:false';
      },
      normalize: function (it, h) {
        const invisible = h.requireVisible();
        if (invisible) return invisible;
        if (!Array.isArray(it.children)) return h.fail('icons[' + h.index + '].children 必须是数组');
        const children = [];
        for (let j = 0; j < it.children.length; j++) {
          const r = h.normalizeChild(it.children[j], h.index + '.children[' + j + ']', h.id);
          if (!r.ok) return r;
          children.push(r.icon);
        }
        return { children: children };
      }
    },
    activate: function (item, ctx) {
      // 容器差异封装在 handler 内，管线不写死 kind === 'folder'。
      // container === 'folder'：文件夹内不允许嵌套，编辑态进设置，非编辑态无响应（保持原入口顺序）。
      if (ctx.container === 'folder') {
        if (ctx.editing) {
          ctx.page.openSetting(JSON.parse(JSON.stringify(item)));
          return { action: 'settings' };
        }
        return { action: 'ignored' };
      }
      // 桌面 / Dock / 搜索：一律打开文件夹面板，编辑态同步抖动。
      ctx.page.setFolder(JSON.parse(JSON.stringify(item)), { editing: ctx.editing });
      return { action: 'folder' };
    }
  },

  article: {
    id: 'article',
    label: '文章',
    canDelete: true,
    creatable: true,
    capabilities: {
      external: 'article',
      needsTapState: true,
      trackRecent: true,
      editBehavior: 'settings'
    },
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
    // 跨机判重键：文章只看 url，扁平字段优先、data.url 兜底（与 activate 同源）。
    importKey: function (item) {
      const flat = typeof item.url === 'string' ? item.url.trim() : '';
      const deep = item.data && typeof item.data.url === 'string' ? item.data.url.trim() : '';
      const url = flat || deep;
      return url ? 'article:' + url : null;
    },
    manifestRule: {
      allow: true,
      inFolder: true,
      hidden: false,
      hiddenError: function (index) {
        return 'icons[' + index + '] 文章图标不支持 visible:false（不发布请直接删掉该行）';
      },
      normalize: function (it, h) {
        const url = typeof it.url === 'string' ? it.url.trim() : '';
        if (!url) return h.fail('icons[' + h.index + '] 文章图标必须有 url');
        const invisible = h.requireVisible();
        if (invisible) return invisible;
        return {
          url: url,
          icon: typeof it.icon === 'string' ? it.icon : '',
          glyph: typeof it.glyph === 'string' ? it.glyph : '文',
          from: typeof it.from === 'string' ? it.from : '#A6BBD0',
          to: typeof it.to === 'string' ? it.to : '#718FA8'
        };
      }
    },
    // 微信官方接口：基础库 3.4.8 起，可打开任意公众号文章
    activate: function (item, ctx) {
      const url = (item.url || item.link || (item.data && item.data.url) || '').trim();
      if (!url) {
        wx.showModal({ title: '未配置文章', content: '编辑该图标，填写公众号文章链接后再点击。', showCancel: false });
        ctx.endJump(); // 本地提示，立即解锁，不锁满 3 秒
        return { action: 'invalid' };
      }
      if (typeof wx.openOfficialAccountArticle !== 'function') {
        wx.showModal({ title: '暂不支持', content: '当前微信版本不支持直接打开公众号文章，请升级微信后重试。', showCancel: false });
        ctx.endJump();
        return { action: 'unsupported' };
      }
      wx.openOfficialAccountArticle({
        url: url,
        success: function (res) {
          // 用户取消时并没有真正跳走：必须解锁，否则闸门锁满 3 秒点不动别的图标。
          if (res && res.cancel) { ctx.endJump(); return; }
          ctx.touchRecent(item.id);
        },
        fail: function (err) {
          // 本次外跳已结束：先解锁，再决定是否弹窗（与小程序分支一致）。
          ctx.endJump();
          const msg = err && err.errMsg ? err.errMsg : '';
          if (/cancel/i.test(msg)) return; // 用户取消静默（一致性修复）
          wx.showModal({
            title: '打开失败：' + (item.name || '文章'),
            content: '请确认链接是有效的公众号文章地址。' + msg,
            showCancel: false
          });
        }
      });
      return { action: 'launched' };
    }
  },

  widget: {
    id: 'widget',
    label: '组件',
    canDelete: true,
    capabilities: {
      external: null,
      needsTapState: false,
      trackRecent: false,
      editBehavior: 'settings'
    },
    defaults: function () {
      return { type: 'app', name: '', glyph: '件', from: '#C2C6C9', to: '#949A9F' };
    },
    validate: function () { return { ok: true }; },
    fields: [],
    // 架构扩展占位 / 未知类型：无比对键，导入时跳过不追加。
    importKey: function () { return null; },
    manifestRule: { allow: false },
    activate: function (item, ctx) {
      wx.showModal({
        title: '暂不支持',
        content: '「' + this.label + '」图标即将支持，请先在设置中更换为小程序。',
        showCancel: false
      });
      return { action: 'unsupported' };
    }
  },

  // 显式声明但未注册的 kind 兜底：阶段 2 就注册（管线第 2 行以它为兜底）。
  // 空壳 capabilities 全 false；点按友好提示，不白屏。阶段 4 只改 detectKind 的返回值。
  unknown: {
    id: 'unknown',
    label: '该类型',
    canDelete: true,
    capabilities: {
      external: null,
      needsTapState: false,
      trackRecent: false,
      editBehavior: 'settings'
    },
    defaults: function () {
      return { type: 'app', name: '', glyph: '应', from: '#C2C6C9', to: '#949A9F' };
    },
    validate: function () { return { ok: false, error: '未知图标类型' }; },
    fields: [],
    importKey: function () { return null; },
    manifestRule: { allow: false },
    activate: function (item, ctx) {
      wx.showModal({
        title: '暂不支持',
        content: '「' + this.label + '」图标即将支持，请先在设置中更换为小程序。',
        showCancel: false
      });
      return { action: 'unsupported' };
    }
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
