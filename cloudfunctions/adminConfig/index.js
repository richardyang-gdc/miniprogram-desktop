/**
 * adminConfig —— 系统管理唯一入口（可复用模块）
 *
 * 职责（设计 v6 §8）：
 *   action: verify | getConfig | setConfig | listMembers | addWhitelist
 *           | removeWhitelist | setMemberActive | getFeatureCatalog | setFeatureCatalog
 *
 * 安全红线（设计 §4.7 / §4.9）：
 *   - 每个 action 都经 hasPermission(openid) 校验，当前比对 ADMIN_OPENIDS 环境变量
 *   - ADMIN_OPENIDS 为空/异常 → 全部拒绝（fail-closed），本机标记、前端传参都不放行
 *   - 管理员白名单只在环境变量，绝不落 members 表（防自我提权）
 *   - 只接受小程序端调用（SOURCE === 'wx_client'）
 *   - members / runtime_config 前端不直连，全部走本云函数管理端身份
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const COLLECTION_MEMBERS = 'members';
const COLLECTION_CONFIG = 'runtime_config';
const CONFIG_DOC = 'runtime';
const DEFAULT_SCOPE = 'layout-tools';

// 管理员白名单：仅环境变量，逗号分隔；空 → fail-closed
function adminOpenids() {
  const raw = process.env.ADMIN_OPENIDS || '';
  return String(raw).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
}

function hasPermission(openid) {
  if (!openid) return false;
  const list = adminOpenids();
  return list.length > 0 && list.indexOf(openid) >= 0;
}

function deny(reason) {
  return { ok: false, reason: reason || 'NO_PERMISSION' };
}

function ok(data) {
  return Object.assign({ ok: true }, data || {});
}

// runtime 文档首次可能不存在：存在则局部 update（不覆盖其它字段），不存在则 set 初始化
async function writeConfigPatch(db, patch, openid) {
  const col = db.collection(COLLECTION_CONFIG);
  const full = Object.assign({}, patch, { updatedAt: Date.now(), updatedBy: openid });
  let exists = true;
  try {
    const res = await col.doc(CONFIG_DOC).get();
    exists = !!(res && res.data);
  } catch (e) {
    exists = false;
  }
  if (exists) {
    await col.doc(CONFIG_DOC).update({ data: full });
  } else {
    await col.doc(CONFIG_DOC).set({
      data: Object.assign({ unlock_enabled: false, unlock_pay: false, unlock_video: false, featureCatalog: [] }, full)
    });
  }
}

// 兼容迁移期旧文档：新 key 缺失时回退旧嵌套/旧字面 key，避免开关在清理前"看起来丢了"
function readFlag(config, key) {
  if (!config) return false;
  if (typeof config[key] === 'boolean') return config[key];
  const legacy = { unlock_enabled: 'enabled', unlock_pay: 'pay', unlock_video: 'video' }[key];
  if (legacy && config.unlock && typeof config.unlock[legacy] === 'boolean') return config.unlock[legacy];
  if (typeof config['unlock.' + legacy] === 'boolean') return config['unlock.' + legacy];
  return false;
}

function cleanOpenid(v) {
  return typeof v === 'string' ? v.trim() : '';
}

exports.main = async function (event) {
  const wx = cloud.getWXContext();
  if (wx.SOURCE !== 'wx_client' || !wx.OPENID) return deny('NOT_WX_CLIENT');
  if (!hasPermission(wx.OPENID)) return deny('NO_PERMISSION');

  const action = event && event.action;
  const db = cloud.database();

  try {
    switch (action) {
      // 暗号2：管理员校验（前端拿到 true 才显示「系统管理」入口）
      case 'verify':
        return ok({ admin: true });

      // 读运行时配置（文档缺失 → 返回出厂默认值，不默认全开）
      case 'getConfig': {
        let data = null;
        try {
          const res = await db.collection(COLLECTION_CONFIG).doc(CONFIG_DOC).get();
          data = res && res.data ? res.data : null;
        } catch (e) { data = null; }
        const config = data || { _id: CONFIG_DOC, unlock_enabled: false, unlock_pay: false, unlock_video: false, featureCatalog: [] };
        // 摊平：前端按新 key 读，同时回退旧数据（迁移期旧字段仍在）
        config.unlock_enabled = readFlag(config, 'unlock_enabled');
        config.unlock_pay = readFlag(config, 'unlock_pay');
        config.unlock_video = readFlag(config, 'unlock_video');
        return ok({ config: config });
      }

      // 写单个开关（key 白名单，防止误写其它字段）
      case 'setConfig': {
        const key = event.key;
        const value = event.value;
        if (key !== 'unlock_enabled' && key !== 'unlock_pay' && key !== 'unlock_video') return deny('BAD_KEY');
        if (typeof value !== 'boolean') return deny('BAD_VALUE');
        const patch = {};
        patch[key] = value;
        await writeConfigPatch(db, patch, wx.OPENID);
        return ok();
      }

      // 列全部会员（付费只读 + 白名单可管理）
      case 'listMembers': {
        const res = await db.collection(COLLECTION_MEMBERS)
          .orderBy('grantedAt', 'desc').limit(200).get();
        return ok({ members: (res && res.data) || [] });
      }

      // 加内部白名单：写 members(source=whitelist, active=true, scope)
      // 重复判定只认 active=true：停用(active=false)的成员再添加等于"重新启用"，
      // 直接复用原记录并恢复 active，避免同一 openid+scope 出现两条互相打架的记录。
      case 'addWhitelist': {
        const target = cleanOpenid(event.openid);
        const scope = cleanOpenid(event.scope) || DEFAULT_SCOPE;
        const note = typeof event.note === 'string' ? event.note.slice(0, 60) : '';
        if (!target) return deny('BAD_OPENID');
        const dup = await db.collection(COLLECTION_MEMBERS)
          .where({ openid: target, scope: scope, source: 'whitelist' }).limit(1).get();
        if (dup && dup.data && dup.data.length) {
          const old = dup.data[0];
          if (old.active === true) return ok({ existed: true });
          await db.collection(COLLECTION_MEMBERS).doc(old._id).update({
            data: { active: true, note: note, reactivatedAt: Date.now(), reactivatedBy: wx.OPENID }
          });
          return ok({ reactivated: true });
        }
        await db.collection(COLLECTION_MEMBERS).add({
          data: {
            openid: target,
            source: 'whitelist',
            active: true,
            scope: scope,
            roles: ['member'],
            note: note,
            grantedAt: Date.now(),
            addedBy: wx.OPENID
          }
        });
        return ok({ added: true });
      }

      // 真删除内部白名单（不可逆）：整条记录移除；付费记录(source=pay)不可删。
      // where 带 source='whitelist'，即使管理员手工误传付费 openid 也删不到。
      case 'removeWhitelist': {
        const target = cleanOpenid(event.openid);
        const scope = cleanOpenid(event.scope) || DEFAULT_SCOPE;
        if (!target) return deny('BAD_OPENID');
        const res = await db.collection(COLLECTION_MEMBERS)
          .where({ openid: target, scope: scope, source: 'whitelist' })
          .remove();
        const changed = res && res.stats ? res.stats.removed : 0;
        return ok({ removed: changed > 0 });
      }

      // 停用/启用内部白名单：只改 active，记录永久保留，方便反复测试无需删了再加。
      // 传 { openid, scope, active: true|false }；只认 source='whitelist'，付费记录不可改。
      case 'setMemberActive': {
        const target = cleanOpenid(event.openid);
        const scope = cleanOpenid(event.scope) || DEFAULT_SCOPE;
        const active = event.active;
        if (!target) return deny('BAD_OPENID');
        if (typeof active !== 'boolean') return deny('BAD_VALUE');
        const patch = {
          active: active,
          updatedAt: Date.now(),
          updatedBy: wx.OPENID
        };
        if (active) {
          patch.reactivatedAt = patch.updatedAt;
          patch.reactivatedBy = wx.OPENID;
        } else {
          patch.revokedAt = patch.updatedAt;
          patch.revokedBy = wx.OPENID;
        }
        const res = await db.collection(COLLECTION_MEMBERS)
          .where({ openid: target, scope: scope, source: 'whitelist' })
          .update({ data: patch });
        const changed = res && res.stats ? res.stats.updated : 0;
        return ok({ updated: changed > 0 });
      }

      // 读功能目录（与 getConfig 同源，单独 action 便于前端语义清晰）
      case 'getFeatureCatalog': {
        let catalog = [];
        try {
          const res = await db.collection(COLLECTION_CONFIG).doc(CONFIG_DOC).get();
          if (res && res.data && Array.isArray(res.data.featureCatalog)) catalog = res.data.featureCatalog;
        } catch (e) { catalog = []; }
        return ok({ catalog: catalog });
      }

      // 一页保存功能目录（设计 §5.8）：整体替换 featureCatalog 数组
      case 'setFeatureCatalog': {
        const list = event.catalog;
        if (!Array.isArray(list) || list.length > 50) return deny('BAD_CATALOG');
        const clean = list.map(function (row) {
          return {
            featureId: String(row.featureId || ''),
            scope: String(row.scope || ''),
            published: !!row.published,
            chargeMode: ['pay', 'video', 'free'].indexOf(row.chargeMode) >= 0 ? row.chargeMode : 'free',
            productId: String(row.productId || ''),
            goodsPrice: Number(row.goodsPrice) || 0,
            priceLabel: String(row.priceLabel || '')
          };
        }).filter(function (row) { return row.featureId && row.scope; });
        await writeConfigPatch(db, { featureCatalog: clean }, wx.OPENID);
        return ok({ saved: clean.length });
      }

      default:
        return deny('BAD_ACTION');
    }
  } catch (e) {
    return { ok: false, reason: 'SERVER_ERROR', message: String(e && e.message || e) };
  }
};
