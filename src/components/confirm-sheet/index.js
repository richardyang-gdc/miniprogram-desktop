// 通用确认滑出面板：从 bottom-sheet 空壳派生，只加标题/正文/按钮，不含任何业务判断。
// 页面传参即可用；confirm / cancel 事件由页面接线到各业务 hidden action。
Component({
  options: {
    multipleSlots: false
  },
  properties: {
    show: { type: Boolean, value: false },
    theme: { type: String, value: 'dark' },
    maskClosable: { type: Boolean, value: true },
    title: { type: String, value: '' },
    content: { type: String, value: '' },
    confirmText: { type: String, value: '确认' },
    cancelText: { type: String, value: '取消' },
    showConfirm: { type: Boolean, value: true },
    showCancel: { type: Boolean, value: true },
    // 危险操作（如删除）用红色确认按钮，普通确认保持默认色
    danger: { type: Boolean, value: false }
  },
  methods: {
    onConfirm: function () {
      this.triggerEvent('confirm');
    },
    onCancel: function () {
      this.triggerEvent('cancel');
    },
    // 点遮罩等同取消，由页面决定如何处理
    onShellClose: function () {
      this.triggerEvent('cancel');
    },
    noop: function () {}
  }
});
