/**
 * 系统管理页（独立页面，靠暗号2 进入；非管理员连页面都进不来）
 *
 * 三块内容（设计 v6 §5.4.2）：
 *   1) 开关：启用解锁体系 / 购买 / 看视频（configSchema 动态渲染 boolean 行）
 *   2) 会员管理：列全部会员；白名单可加/删，付费记录只读
 *   3) 功能上架：featureCatalog 表（上架/收费模式/价格镜像/道具ID），一页保存
 *
 * 所有读写经 admin 模块 → adminConfig 云函数（云端二次校验管理员），前端不直连数据库。
 */
const admin = require('../../modules/admin/index.js');
const pay = require('../../modules/pay/index.js');
const storage = require('../../services/storage.js');

const SCOPE = pay.config.products[0].scope;

// 上架列表 = 出厂基线 ∪ 云端目录（云端按 featureId 覆盖，云端新增的也保留）。
// 保证管理员始终能看到所有可上架的内置功能，不会因为云端目录为空而没有可操作项。
function mergeCatalog(cloudCatalog) {
  const rows = [];
  (pay.config.catalogBaseline || []).forEach(function (base) {
    const hit = (cloudCatalog || []).find(function (r) { return r && r.featureId === base.featureId; });
    rows.push(Object.assign({}, base, hit || {}));
  });
  (cloudCatalog || []).forEach(function (r) {
    if (!r || !r.featureId || rows.some(function (x) { return x.featureId === r.featureId; })) return;
    rows.push(Object.assign({}, r));
  });
  return rows;
}

Page({
  data: {
    statusBarHeight: 20,
    loading: true,
    // 开关（按 configSchema 的 boolean 项渲染）
    switches: [],
    // 会员
    members: [],
    memberInput: '',
    memberNote: '',
    // 功能上架
    catalog: [],
    // 提示
    toast: ''
  },

  onLoad: function () {
    let h = 20;
    try { h = wx.getSystemInfoSync().statusBarHeight || 20; } catch (e) {}
    this.setData({ statusBarHeight: h });
    // 单机版兜底：系统管理页不该可达（app.json 已移除注册、入口隐藏）。
    // 万一被深链/旧分包带进来，直接返回首页，绝不发起任何云调用。
    if (admin.isStandalone && admin.isStandalone()) {
      wx.showToast({ title: '当前版本无此功能', icon: 'none' });
      setTimeout(function () { wx.navigateBack({ delta: 1, fail: function () { wx.reLaunch({ url: '/pages/index/index' }); } }); }, 800);
      return;
    }
    this.reload();
  },

  reload: function () {
    const that = this;
    this.setData({ loading: true });
    Promise.all([
      admin.getConfig(),
      admin.listMembers(),
      admin.getFeatureCatalog()
    ]).then(function (results) {
      const config = results[0] || {};
      const members = results[1] || [];
      const catalog = results[2] || [];
      const switches = admin.config.configSchema
        .filter(function (s) { return s.type === 'boolean'; })
        .map(function (s) {
          return { key: s.key, label: s.label, on: config[s.key] === true };
        });
      that.setData({ switches: switches, members: members, catalog: mergeCatalog(catalog), loading: false });
    }).catch(function () {
      that.setData({ loading: false });
      that._showToast('加载失败，请重试');
    });
  },

  onToggleSwitch: function (e) {
    const key = e.currentTarget.dataset.key;
    const idx = this.data.switches.findIndex(function (s) { return s.key === key; });
    if (idx < 0) return;
    const next = !this.data.switches[idx].on;
    const that = this;
    admin.setConfig(key, next).then(function (res) {
      if (!res || !res.ok) { that._showToast('设置失败'); return; }
      const switches = that.data.switches.slice();
      switches[idx].on = next;
      that.setData({ switches: switches });
      that._showToast('已保存');
    });
  },

  onMemberInput: function (e) { this.setData({ memberInput: e.detail.value }); },
  onMemberNote: function (e) { this.setData({ memberNote: e.detail.value }); },

  onAddMember: function () {
    const that = this;
    const oid = (this.data.memberInput || '').trim();
    if (!oid) { this._showToast('请输入 openid'); return; }
    admin.addWhitelist(oid, this.data.memberNote || '', SCOPE).then(function (res) {
      if (!res || !res.ok) { that._showToast('添加失败'); return; }
      that.setData({ memberInput: '', memberNote: '' });
      that._showToast(res.existed ? '已存在' : '已添加');
      that.reload();
    });
  },

  // 真删除白名单记录（不可逆）：确认文案必须说清"不可恢复"，与「停用」区分开。
  onRemoveMember: function (e) {
    const oid = e.currentTarget.dataset.openid;
    const that = this;
    wx.showModal({
      title: '删除会员',
      content: '将永久删除该白名单记录，不可恢复。确定删除吗？',
      success: function (r) {
        if (!r.confirm) return;
        admin.removeWhitelist(oid, SCOPE).then(function (res) {
          if (!res || !res.ok) { that._showToast('删除失败'); return; }
          that._showToast('已删除');
          that.reload();
        });
      }
    });
  },

  // 停用/启用：记录保留、可反复切换，用于测试白名单生效与失效。
  // dataset.active 是 boolean（WXML 传 {{item.active}}），取反后显式传给云端，不用 toggle。
  onToggleMemberActive: function (e) {
    const ds = e.currentTarget.dataset;
    const oid = ds.openid;
    const next = ds.active !== true;
    const that = this;
    admin.setMemberActive(oid, next, SCOPE).then(function (res) {
      if (!res || !res.ok || !res.updated) { that._showToast('操作失败'); return; }
      that._showToast(next ? '已停用' : '已启用');
      that.reload();
    });
  },

  // 功能上架：改某行的上架开关 / 收费模式 / 价格镜像，点「保存上架配置」整体提交
  onTogglePublished: function (e) {
    const idx = Number(e.currentTarget.dataset.index);
    const catalog = this.data.catalog.slice();
    if (!catalog[idx]) return;
    catalog[idx].published = !catalog[idx].published;
    this.setData({ catalog: catalog });
  },
  onChargeMode: function (e) {
    const idx = Number(e.currentTarget.dataset.index);
    const catalog = this.data.catalog.slice();
    if (!catalog[idx]) return;
    const modes = ['pay', 'video', 'free'];
    const cur = modes.indexOf(catalog[idx].chargeMode);
    catalog[idx].chargeMode = modes[(cur + 1) % modes.length];
    this.setData({ catalog: catalog });
  },
  onPriceInput: function (e) {
    const idx = Number(e.currentTarget.dataset.index);
    const catalog = this.data.catalog.slice();
    if (!catalog[idx]) return;
    catalog[idx].goodsPrice = Number(e.detail.value) || 0;
    this.setData({ catalog: catalog });
  },
  onSaveCatalog: function () {
    const that = this;
    const catalog = this.data.catalog;
    admin.setFeatureCatalog(catalog).then(function (res) {
      if (!res || !res.ok) { that._showToast('保存失败'); return; }
      // 同步写本机缓存：管理员下次冷启动按这份目录决定图标显隐（普通用户无此缓存，不受影响）
      storage.saveCatalogCache(catalog);
      that._showToast('已保存，重启后生效');
    });
  },

  onBack: function () { wx.navigateBack(); },

  _showToast: function (msg) {
    this.setData({ toast: msg });
    const that = this;
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(function () { that.setData({ toast: '' }); }, 1800);
  }
});
