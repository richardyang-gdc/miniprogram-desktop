App({
  globalData: {},

  onLaunch() {
    // 云开发初始化（环境 ID 唯一写死处）；云能力失败不影响小程序本体启动
    try {
      if (wx.cloud) {
        wx.cloud.init({ env: 'cloud1-d0g9wlc2c184c5ce4', traceUser: false });
      }
    } catch (e) {
      console.warn('[manager] cloud init failed', e);
    }
    console.log('[manager] launched');
  }
});
