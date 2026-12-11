/**
 * queryEntitlement —— 支付链路的「登录」入口
 *
 * 职责（设计 v6 §8）：
 *   - 从 getWXContext().OPENID 取当前用户身份（微信网关注入，前端无法伪造）
 *   - 查 members 表：openid + scope + active=true 命中即该 scope 的 VIP
 *   - 读 runtime_config：通道开关 + featureCatalog 一并返回
 *   - 承担 7 天续期：前端拿 syncedAt 决定写不写本机标记
 *
 * 安全（fail-closed）：
 *   - 只接受小程序端调用（SOURCE === 'wx_client'），其它来源一律拒绝、不回传身份
 *   - 配置/集合读取异常 → vip:false、通道全关、catalog=null（前端回退出厂基线）
 *   - 不依赖 _openid 自动字段；members.openid 由 adminConfig/payNotify 显式写入
 */
const cloud = require('wx-server-sdk');
const unlockCrypto = require('./unlock-crypto.js');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const COLLECTION_MEMBERS = 'members';
const COLLECTION_CONFIG = 'runtime_config';
const CONFIG_DOC = 'runtime';
const DEFAULT_SCOPE = 'layout-tools';

function fail(reason) {
  return {
    ok: false,
    vip: false,
    reason: reason || 'DENIED',
    source: '',
    openid: '',
    channels: { enabled: false, pay: false, video: false, whitelist: false },
    catalog: null,
    syncedAt: 0
  };
}

exports.main = async function (event) {
  const wx = cloud.getWXContext();

  // 身份与来源校验：只有小程序端调用才可信
  if (wx.SOURCE !== 'wx_client' || !wx.OPENID) {
    return fail('NOT_WX_CLIENT');
  }

  const openid = wx.OPENID;
  const scope = (event && typeof event.scope === 'string' && event.scope.trim())
    ? event.scope.trim() : DEFAULT_SCOPE;

  const db = cloud.database();

  // 1) 读运行时配置（失败回退：通道全关、目录交给本地基线）
  let config = null;
  try {
    const res = await db.collection(COLLECTION_CONFIG).doc(CONFIG_DOC).get();
    config = res && res.data ? res.data : null;
  } catch (e) {
    config = null;
  }

  // 开关读取：优先新 key（下划线字面），回退旧嵌套/旧字面 key（迁移期兼容）
  function flag(key, legacy) {
    if (!config) return false;
    if (typeof config[key] === 'boolean') return config[key] === true;
    if (config.unlock && typeof config.unlock[legacy] === 'boolean') return config.unlock[legacy] === true;
    return config['unlock.' + legacy] === true;
  }
  const channels = {
    // ★解锁体系总开关（默认 false=直通）：管理员配好后台后从系统管理打开，闸门才生效
    enabled: flag('unlock_enabled', 'enabled'),
    pay: flag('unlock_pay', 'pay'),
    video: flag('unlock_video', 'video'),
    // 内部白名单是常驻能力，不设通道开关：配置读取失败也不影响白名单判定
    whitelist: true
  };
  const catalog = (config && Array.isArray(config.featureCatalog)) ? config.featureCatalog : null;

  // 2) 查会员：openid + scope + active=true，多条取最新一条（新单覆盖旧单）
  let member = null;
  try {
    const res = await db.collection(COLLECTION_MEMBERS)
      .where({ openid: openid, scope: scope, active: true })
      .orderBy('grantedAt', 'desc')
      .limit(1)
      .get();
    member = res && res.data && res.data.length ? res.data[0] : null;
  } catch (e) {
    member = null;
  }

  // 3) token 验签（第 7 项：线上接入同一验签，与白名单并行）
  //    vip = 白名单 active || 有效 token；token 用真 openid 摘要作 uid，前端无法伪造。
  //    云函数没配 UNLOCK_PUBLIC_KEY 时 token 一律无效，白名单路径不受影响（fail-safe）。
  let tokenGrants = [];
  let tokenVip = false;
  if (event && typeof event.token === 'string' && event.token) {
    const now = Date.now();
    const vr = unlockCrypto.verifyGrant(event.token, { uid: openid, now: now });
    if (vr.valid) {
      // verifyGrant.valid 只表示「码里至少有一个 scope 未过期」，不能据此放行所有 scope。
      // 必须按本次请求的 scope 再判一次到期：一码多功能中已过期的那个 scope 仍应被拒。
      const today = unlockCrypto.dayNumber(now);
      tokenGrants = (vr.grants || []).filter(function (g) {
        return g.scope === scope && typeof g.e === 'number' && g.e > today;
      });
      tokenVip = tokenGrants.length > 0;
    }
  }

  return {
    ok: true,
    vip: !!member || tokenVip,
    source: member ? (member.source || '') : (tokenVip ? 'token' : ''),
    openid: openid,
    scope: scope,
    channels: channels,
    catalog: catalog,
    grants: tokenGrants,
    syncedAt: (member || tokenVip) ? Date.now() : 0
  };
};
