var runtime = require('./config/runtime.js');

App({
  globalData: {},

  onLaunch() {
    // 单机版零云依赖：跳过 wx.cloud 初始化，整个运行期不触碰任何云能力。
    // 联机版：云开发初始化（环境 ID 唯一写死处）；云能力失败不影响小程序本体启动。
    if (runtime.cloudAllowed()) {
      try {
        if (wx.cloud) {
          wx.cloud.init({ env: 'cloud1-d0g9wlc2c184c5ce4', traceUser: false });
        }
      } catch (e) {
        console.warn('[manager] cloud init failed', e);
      }
    }
    console.log('[manager] launched', runtime.mode);
  }
});
