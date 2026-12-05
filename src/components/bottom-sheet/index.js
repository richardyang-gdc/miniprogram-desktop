// 通用底部滑出面板：只负责外壳（遮罩 / 上滑进入 / 下滑退出 / 上边缘圆角 / 贴底含安全区）。
// 内容通过 slot 由使用方提供，高度随内容自适应；深浅主题由使用方传入。
Component({
  options: {
    multipleSlots: false
  },
  properties: {
    show: { type: Boolean, value: false },
    theme: { type: String, value: 'dark' },
    maskClosable: { type: Boolean, value: true }
  },
  methods: {
    onMaskTap: function () {
      if (this.data.maskClosable) this.triggerEvent('close');
    },
    onPanelTap: function () {},
    noop: function () {}
  }
});
