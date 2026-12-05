/**
 * 定时器页面
 *
 * - 三种模式：番茄钟（番茄时长 → 短休息 → 回到待机）、正计时（无限、60 秒一圈）、倒计时（选时走一圈）。
 * - 圆环由 canvas 2d 逐帧绘制：底环 + 走过的弧 + 圆点，圆点压在环线中线上，运动连续无跳步。
 * - 环境音：静音 / 滴答（机械表「滴—答」合成 WAV，逐秒交替）/ 木鱼（合成「笃」声）/ 自定义（选音频）。
 * - 沉浸模式：开始播放 3 秒后自动进入，只留中间圆环，轻触屏幕退出。
 * - 设置（番茄时长 / 短休息时长 / 倒计时时长）统一在右上角设置弹窗里，改动即存本地。
 * - 不保持会话状态：返回桌面即 onUnload，清理定时器与音频；但设置长期保留（minimalist_timer_settings_v1）。
 * - 主题跟随桌面：storage.loadState().settings.theme。
 */

const storage = require('../../services/storage.js');
const themeFeature = require('../../features/theme.js');

const MODES = [
  { id: 'pomodoro', label: '番茄钟' },
  { id: 'countup', label: '正计时' },
  { id: 'countdown', label: '倒计时' }
];

const AMBIENT_OPTIONS = [
  { id: 'silent', label: '静音' },
  { id: 'tick', label: '滴答' },
  { id: 'woodblock', label: '木鱼' },
  { id: 'custom', label: '自定义' }
];

const MINUTE_OPTIONS = [];
for (let m = 1; m <= 60; m++) MINUTE_OPTIONS.push(m + ' 分钟');

// 倒计时时长：5..60 步长 5，最后一项「自定义」允许输入任意分钟
const COUNTDOWN_OPTIONS = [];
for (let m = 5; m <= 60; m += 5) COUNTDOWN_OPTIONS.push(m + ' 分钟');
COUNTDOWN_OPTIONS.push('自定义');
const COUNTDOWN_CUSTOM_INDEX = COUNTDOWN_OPTIONS.length - 1;

// 设置持久化：key 独立于桌面状态，避免污染 home_state_v3 的结构与迁移逻辑
const MINIMALIST_TIMER_SETTINGS_KEY = 'minimalist_timer_settings_v1';
// 各时长允许的分钟范围（自定义倒计时放宽到 10 小时）
const RANGE = { pomodoro: [1, 60], rest: [1, 60], countdown: [1, 600] };

// 时长 → 倒计时选项下标；不是 5 的倍数就落在「自定义」上
function countdownIndexOf(min) {
  if (min >= 5 && min <= 60 && min % 5 === 0) return min / 5 - 1;
  return COUNTDOWN_CUSTOM_INDEX;
}

// 读取本地设置；没有或结构不对都返回 null，由调用方用默认值
function readMinimalistTimerSettings() {
  let raw = null;
  try { raw = wx.getStorageSync(MINIMALIST_TIMER_SETTINGS_KEY); } catch (e) { return null; }
  return raw && typeof raw === 'object' ? raw : null;
}

// 把存下来的值收敛到合法区间；非法值一律回退默认
function clampMin(value, range, fallback) {
  const n = Math.round(Number(value));
  if (!isFinite(n) || n < range[0] || n > range[1]) return fallback;
  return n;
}

const FRAME_MS = 16;      // 绘制帧间隔（约 60fps），圆点靠它连续运动
const DIAL_RPX = 448;     // 圆环直径（rpx），与 WXSS .dial-wrap 一致
const STROKE_RPX = 4;     // 环线宽（rpx）
const DOT_RPX = 20;       // 圆点直径（rpx）
// 画布比环每边多出的余量（rpx）：圆点半径 10rpx + 2rpx 呼吸空间，
// 少了它圆点走到环顶/环底时会被画布边缘裁掉一半
const CANVAS_PAD_RPX = 12;
const CANVAS_RPX = DIAL_RPX + CANVAS_PAD_RPX * 2;   // 472，与 WXSS .dial-canvas 一致

// 导航条高度（rpx）= .mode-tab 的 56rpx + .mode-tabs 上下内边距各 6rpx；改了 WXSS 要同步这里
const NAV_RPX = 68;
// 按钮栏高度（rpx）= .play-btn 的 131rpx；用于反算按钮栏上方与屏幕底部的间距
const CONTROLS_RPX = 131;
// 开始播放后多久自动进入沉浸模式（ms）
const IMMERSIVE_DELAY = 3000;

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function fmtTime(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60);
}

/**
 * 合成单声道 16bit PCM WAV。
 * freq 主频；durationMs 时长；decay 衰减系数（越大越短促）。
 */
function makeWav(freq, durationMs, decay, volume) {
  const rate = 22050;
  const n = Math.floor(rate * durationMs / 1000);
  const dataLen = n * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  function writeStr(off, s) {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  }
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLen, true);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.exp(-t * decay);
    const sample = Math.sin(2 * Math.PI * freq * t) * env * volume;
    view.setInt16(44 + i * 2, Math.floor(sample * 32767), true);
  }
  return buf;
}

/**
 * 把 -1..1 的浮点样本写成单声道 16bit PCM WAV。
 * 统一在这里加头 + 限幅，各合成函数只管算样本。
 */
function buildWav(samples) {
  const rate = 22050;
  const n = samples.length;
  const dataLen = n * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  function writeStr(off, s) {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  }
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLen, true);
  for (let i = 0; i < n; i++) {
    let v = samples[i];
    if (v > 1) v = 1; else if (v < -1) v = -1;
    view.setInt16(44 + i * 2, Math.floor(v * 32767), true);
  }
  return buf;
}

/**
 * 敲击声合成：短噪声激励 → 若干衰减模态（两极点谐振器）→ 一阶低通 → 归一化。
 *
 * 上一版是「几路正弦直接相加」，谐波齐全、又都堆在高频，听感是瓷器的「叮」。
 * 真实的敲击（机械表落锁、木鱼）是：极短的宽频冲击 + 少数几个低频模态，
 * 高频衰减极快、整体偏闷。所以这里：
 *   1) 激励只有 0.5ms 起音 + 几毫秒噪声，不含持续音；
 *   2) 模态压在 2.4kHz 以下，用 ring 控制余音长短；
 *   3) 输出走级联低通（2–3 阶、4kHz 上下），砍掉“玻璃/瓷器”的沙沙高频，
 *      但保留起音那一下的高频冲击，所以是“脆”而不是“闷”；
 *   4) 最后归一化到目标峰值，响度不受模态数量影响。
 *
 * modes: [{ f: 频率Hz, a: 相对幅度, ring: 反馈系数（越接近 1 余音越长）}]
 * opts:  { durationMs, volume, excitationMs, lowpassHz, click, body:[Hz, 幅度, 衰减], seed }
 */
function makeStrike(modes, opts) {
  const rate = 22050;
  const n = Math.floor((rate * opts.durationMs) / 1000);
  const exc = new Float64Array(n);
  let seed = opts.seed || 20261202;
  function rnd() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed / 0x7fffffff) * 2 - 1;
  }
  const excTau = (opts.excitationMs || 4) / 1000;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const attack = t < 0.0005 ? t / 0.0005 : 1;   // 0.5ms 起音，去掉方波般的硬边
    exc[i] = rnd() * attack * Math.exp(-t / excTau);
  }

  const out = new Float64Array(n);
  modes.forEach(function (m) {
    const w = (2 * Math.PI * m.f) / rate;
    const r = m.ring;
    const a1 = 2 * r * Math.cos(w);
    const a2 = -r * r;
    const gain = (1 - r) * m.a;   // 峰值增益归一到 1，模态之间按幅度公平混合
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < n; i++) {
      const y = exc[i] + a1 * y1 + a2 * y2;
      out[i] += y * gain;
      y2 = y1;
      y1 = y;
    }
  });

  // 少量直通噪声＝敲下去那一下的“接触声”，没有它只剩一个纯音，像电子蜂鸣
  const click = opts.click || 0;
  if (click) for (let i = 0; i < n; i++) out[i] += exc[i] * click;

  // 腔体低频：表壳 / 木鱼的腔，给声音一点厚度
  if (opts.body) {
    const bf = opts.body[0];
    const ba = opts.body[1];
    const bd = opts.body[2];
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      out[i] += Math.sin(2 * Math.PI * bf * t) * ba * Math.exp(-t * bd);
    }
  }

  // 低通：一阶只有 6dB/oct，5kHz 往上几乎照收，瓷器味就是这么来的。
  // 这里级联 2–3 级（12–18dB/oct），把高频噪声真正按下去，只留低频腔体与冲击边。
  const poles = opts.lowpassPoles || 2;
  const fc = (opts.lowpassHz || 3000) * 1.25;   // 级联会拉低截止点，这里补回来
  const alpha = 1 - Math.exp((-2 * Math.PI * fc) / rate);
  for (let p = 0; p < poles; p++) {
    let lp = 0;
    for (let i = 0; i < n; i++) {
      lp += alpha * (out[i] - lp);
      out[i] = lp;
    }
  }
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.abs(out[i]);
    if (v > peak) peak = v;
  }
  const scale = peak > 0 ? opts.volume / peak : 0;
  const samples = new Float64Array(n);
  for (let i = 0; i < n; i++) samples[i] = out[i] * scale;
  return buildWav(samples);
}

// 「滴」：机械表擒纵落锁，短、干脆但不亮
const TICK_MODES = [
  { f: 1180, a: 1.00, ring: 0.9900 },
  { f: 590, a: 0.55, ring: 0.9906 },
  { f: 2360, a: 0.28, ring: 0.9890 }
];
// 「答」：另一侧落锁，基频更低、余音略长
const TOCK_MODES = [
  { f: 920, a: 1.00, ring: 0.9906 },
  { f: 462, a: 0.55, ring: 0.9912 },
  { f: 1840, a: 0.26, ring: 0.9890 }
];
// 木鱼：腔体大、模态少、余音比机械表长，敲下去是「笃」不是「叮」
// 木鱼（空腔）：基频弱、二三次模态强，才「空」而不「闷」；第四个模态补通透度
const WOOD_MODES = [
  { f: 800, a: 0.55, ring: 0.9950 },
  { f: 1600, a: 1.00, ring: 0.9945 },
  { f: 2500, a: 0.65, ring: 0.9940 },
  { f: 3600, a: 0.30, ring: 0.9935 }
];

Page({
  data: {
    theme: 'dark',
    modes: MODES,
    ambientOptions: AMBIENT_OPTIONS,
    minuteOptions: MINUTE_OPTIONS,
    countdownOptions: COUNTDOWN_OPTIONS,

    mode: 'pomodoro',
    modeIndex: 0,
    running: false,
    started: false,
    finished: false,
    resting: false,
    timeText: '25:00',

    pomodoroMin: 25,
    pomodoroIndex: 24,
    restMin: 5,
    restIndex: 4,
    countdownMin: 5,
    countdownIndex: 0, // COUNTDOWN_OPTIONS[0] === '5 分钟'

    ambient: 'silent',
    settingsOpen: false,
    soundOpen: false,
    immersive: false,   // 沉浸模式：只留中间圆环，轻触屏幕退出

    // 返回按钮：与微信右上角胶囊同高、同尺寸，左右对称（真机按胶囊实测校准）
    backTop: 32,
    backLeft: 14,
    backSize: 32,
    // 导航行起点：返回按钮下沿再留两个导航条的高度
    headerTop: 78,
    // 按钮栏离屏幕底部：两个导航条的高度
    bottomGap: 68
  },

  // 实例状态（不进 setData，避免每帧传大数据）
  _elapsed: 0,
  _startTs: 0,
  _total: 0,        // 本轮总时长快照（ms）：计时中改设置不影响正在跑的这轮
  _ticker: null,
  _tickSoundTimer: null,
  _immTimer: null,      // 进入沉浸模式的延时器
  _tickToggle: false,   // 滴/答交替
  _tickCtx: null,
  _tockCtx: null,
  _woodCtx: null,
  _dingCtx: null,
  _customCtx: null,
  _tickPath: '',
  _tockPath: '',
  _woodPath: '',
  _dingPath: '',
  _customPath: '',
  _endHandled: false,

  // 圆环绘制状态
  _ctx: null,
  _size: 0,
  _ring: 0,
  _stroke: 0,
  _dotR: 0,
  _baseColor: '',
  _trailColor: '',
  _progress: 0,   // 0..1，走过的比例
  _timeText: '',

  onLoad: function () {
    let theme = 'dark';
    try {
      theme = storage.loadState().settings.theme === 'light' ? 'light' : 'dark';
    } catch (e) {}

    // 读取微信胶囊位置：返回按钮与胶囊同一水平线、同高，左边距与胶囊右边距对称
    let statusBarHeight = 20;
    let windowWidth = 375;
    let windowHeight = 667;
    try {
      const info = wx.getSystemInfoSync();
      statusBarHeight = info.statusBarHeight || 20;
      windowWidth = info.windowWidth || 375;
      windowHeight = info.windowHeight || 667;
    } catch (e) {}
    let backTop = statusBarHeight + 8;
    let backSize = 32;
    try {
      const menu = wx.getMenuButtonBoundingClientRect
        ? wx.getMenuButtonBoundingClientRect() : null;
      if (menu && menu.height > 0) {
        backTop = menu.top;
        backSize = menu.height;
      }
    } catch (e) {}
    const backLeft = Math.max(8, Math.round(windowWidth * 0.037));
    const rpx = windowWidth / 750;
    this._rpx = rpx;

    // 导航条：返回按钮下沿再让一个导航条的高度
    const navH = NAV_RPX * rpx;
    const headerTop = backTop + backSize + navH;

    // 垂直节奏：环固定在屏幕正中，导航条与按钮栏到环等距，
    // 两个间距由「屏幕高度 - 上下已占用的空间」反算，因此各机型都成立、不写死
    const ringPx = DIAL_RPX * rpx;
    const ctrlPx = CONTROLS_RPX * rpx;
    const ringTop = windowHeight / 2 - ringPx / 2;
    const ringBottom = windowHeight / 2 + ringPx / 2;
    const gap = Math.max(0, ringTop - (headerTop + navH));          // 导航条下沿 → 环
    const bottomGap = Math.max(0, windowHeight - (ringBottom + gap + ctrlPx)); // 按钮栏 → 屏幕底

    // 读上次保存的设置（时长 / 环境音 / 自定义音频），非法值回退默认
    const saved = readMinimalistTimerSettings();
    const pomodoroMin = saved ? clampMin(saved.pomodoroMin, RANGE.pomodoro, 25) : 25;
    const restMin = saved ? clampMin(saved.restMin, RANGE.rest, 5) : 5;
    const countdownMin = saved ? clampMin(saved.countdownMin, RANGE.countdown, 5) : 5;
    let ambient = saved && (saved.ambient === 'tick' || saved.ambient === 'woodblock'
      || saved.ambient === 'custom') ? saved.ambient : 'silent';
    let customPath = saved && typeof saved.customPath === 'string' ? saved.customPath : '';
    if (customPath) {
      // 文件可能已被系统清理：读不到就当没有
      try { wx.getFileSystemManager().accessSync(customPath); } catch (e) { customPath = ''; }
    }
    if (customPath) {
      this._customPath = customPath;
    } else if (ambient === 'custom') {
      ambient = 'silent';
    }

    const initialText = fmtTime(pomodoroMin * 60);
    this._timeText = initialText;

    this.setData({
      theme: theme,
      backTop: backTop,
      backLeft: backLeft,
      backSize: backSize,
      headerTop: headerTop,
      bottomGap: bottomGap,
      pomodoroMin: pomodoroMin,
      pomodoroIndex: pomodoroMin - 1,
      restMin: restMin,
      restIndex: restMin - 1,
      countdownMin: countdownMin,
      countdownIndex: countdownIndexOf(countdownMin),
      ambient: ambient,
      timeText: initialText
    }, function () {
      themeFeature.applyThemeBg(theme);
    });
    this._prepareSounds();
  },

  onReady: function () {
    // 初始化圆环画布：按 dpr 放大，绘图坐标仍用 CSS px
    const that = this;
    wx.createSelectorQuery().select('#dial')
      .fields({ node: true, size: true })
      .exec(function (res) {
        const item = res && res[0];
        if (!item || !item.node) return;
        const canvas = item.node;
        const ctx = canvas.getContext('2d');
        let dpr = 2;
        try { dpr = wx.getSystemInfoSync().pixelRatio || 2; } catch (e) {}
        canvas.width = item.width * dpr;
        canvas.height = item.height * dpr;
        ctx.scale(dpr, dpr);

        const rpx = that._rpx || (item.width / CANVAS_RPX);
        that._ctx = ctx;
        that._size = item.width;                 // 画布边长（px）
        that._ring = DIAL_RPX * rpx;             // 环直径（px），比画布小两圈余量
        that._stroke = STROKE_RPX * rpx;
        that._dotR = (DOT_RPX * rpx) / 2;
        that._setDialColors();
        that._draw();
      });
  },

  // 环与圆点的颜色跟随主题：深色用浅色，浅色用深色
  _setDialColors: function () {
    const light = this.data.theme === 'light';
    this._baseColor = light ? 'rgba(60, 60, 70, 0.24)' : 'rgba(238, 238, 243, 0.26)';
    this._trailColor = light ? '#2A2A2E' : '#F5F5F7';
  },

  // 逐帧绘制：底环 → 走过的弧 → 圆点（压在环线中线上）
  _draw: function () {
    const ctx = this._ctx;
    if (!ctx || !this._size) return;
    const size = this._size;                 // 画布边长（含圆点余量）
    const stroke = this._stroke;
    // 环直径独立于画布边长：画布留了余量，环仍是 448rpx，圆点因此不会被边缘裁切
    const ring = this._ring || (size - stroke);
    const r = (ring - stroke) / 2;
    const cx = size / 2;
    const cy = size / 2;
    const p = this._progress;

    ctx.clearRect(0, 0, size, size);

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = stroke;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = this._baseColor;
    ctx.stroke();

    if (p > 0) {
      const start = -Math.PI / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, start + Math.PI * 2 * p);
      ctx.lineWidth = stroke;
      ctx.lineCap = 'round';
      ctx.strokeStyle = this._trailColor;
      ctx.stroke();
    }

    const a = -Math.PI / 2 + Math.PI * 2 * p;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, this._dotR, 0, Math.PI * 2);
    ctx.fillStyle = this._trailColor;
    ctx.fill();
  },

  onBack: function () {
    wx.navigateBack({
      fail: function () {
        wx.switchTab && wx.switchTab({ url: '/pages/index/index' });
      }
    });
  },

  onHide: function () {
    this._clearAll();
    this._exitImmersive();
  },
  onUnload: function () { this._clearAll(); },

  // 从后台回到前台：计时仍在跑就把逐帧绘制与环境音接回去（否则会看着像卡住）
  onShow: function () {
    if (this.data.running && !this._ticker) {
      this._startTicker();
      this._startAmbient();
    }
  },

  // ---------- 沉浸模式 ----------
  // 开始播放 3 秒后自动进入：隐藏返回、导航、按钮，只留中间圆环
  _scheduleImmersive: function () {
    this._cancelImmersiveTimer();
    const that = this;
    this._immTimer = setTimeout(function () {
      that._immTimer = null;
      if (that.data.running && !that.data.immersive) that.setData({ immersive: true });
    }, IMMERSIVE_DELAY);
  },

  _cancelImmersiveTimer: function () {
    if (this._immTimer) { clearTimeout(this._immTimer); this._immTimer = null; }
  },

  // 退出沉浸：轻触、暂停、结束、切模式、重置、切后台都要回到常规界面
  _exitImmersive: function () {
    this._cancelImmersiveTimer();
    if (this.data.immersive) this.setData({ immersive: false });
  },

  onExitImmersive: function () {
    this._exitImmersive();
    // 轻触只是把界面叫回来，不是取消沉浸：手停 3 秒后仍会自动淡入
    if (this.data.running) this._scheduleImmersive();
  },

  // ---------- 声音准备 ----------
  _prepareSounds: function () {
    try {
      const fs = wx.getFileSystemManager();
      const dir = wx.env.USER_DATA_PATH;
      this._tickPath = dir + '/minimalist-timer-tick.wav';
      this._tockPath = dir + '/minimalist-timer-tock.wav';
      this._woodPath = dir + '/minimalist-timer-wood.wav';
      this._dingPath = dir + '/minimalist-timer-ding.wav';
      // 「滴」与「答」：机械表擒纵两侧落锁的两种声音，逐秒交替
      fs.writeFileSync(this._tickPath, makeStrike(TICK_MODES, {
        durationMs: 50, volume: 0.30, excitationMs: 3.5,
        lowpassHz: 4600, lowpassPoles: 2,
        click: 0.36, body: [185, 0.22, 110], seed: 7717
      }));
      fs.writeFileSync(this._tockPath, makeStrike(TOCK_MODES, {
        durationMs: 65, volume: 0.32, excitationMs: 3.5,
        lowpassHz: 4600, lowpassPoles: 2,
        click: 0.34, body: [150, 0.24, 100], seed: 3313
      }));
      // 木鱼：单一声，均匀重复；空腔共鸣（弱基频 + 强泛音）+ 更亮的低通
      fs.writeFileSync(this._woodPath, makeStrike(WOOD_MODES, {
        durationMs: 100, volume: 0.45, excitationMs: 1.2,
        lowpassHz: 7000, lowpassPoles: 2,
        click: 0.35, body: [460, 0.05, 260], seed: 9091
      }));
      fs.writeFileSync(this._dingPath, makeWav(880, 620, 5, 0.32));
      this._tickCtx = wx.createInnerAudioContext();
      this._tickCtx.src = this._tickPath;
      this._tockCtx = wx.createInnerAudioContext();
      this._tockCtx.src = this._tockPath;
      this._woodCtx = wx.createInnerAudioContext();
      this._woodCtx.src = this._woodPath;
      this._dingCtx = wx.createInnerAudioContext();
      this._dingCtx.src = this._dingPath;
    } catch (e) {
      this._tickCtx = null;
      this._tockCtx = null;
      this._woodCtx = null;
      this._dingCtx = null;
    }
  },

  _playOnce: function (ctx) {
    if (!ctx) return;
    try { ctx.stop(); } catch (e) {}
    try { ctx.seek(0); } catch (e) {}
    try { ctx.play(); } catch (e) {}
  },

  _playTick: function () {
    // 每秒换一次音：滴 → 答 → 滴 → 答
    this._tickToggle = !this._tickToggle;
    this._playOnce(this._tickToggle ? this._tickCtx : this._tockCtx);
  },
  _playDing: function () { this._playOnce(this._dingCtx); },

  _startAmbient: function () {
    this._stopAmbient();
    const ambient = this.data.ambient;
    const that = this;
    if (ambient === 'tick') {
      this._playTick();
      this._tickSoundTimer = setInterval(function () { that._playTick(); }, 1000);
    } else if (ambient === 'woodblock') {
      this._playOnce(this._woodCtx);
      this._tickSoundTimer = setInterval(function () {
        that._playOnce(that._woodCtx);
      }, 1000);
    } else if (ambient === 'custom' && this._customPath) {
      if (!this._customCtx) {
        this._customCtx = wx.createInnerAudioContext();
        this._customCtx.loop = true;
      }
      this._customCtx.src = this._customPath;
      try { this._customCtx.play(); } catch (e) {}
    }
  },

  _stopAmbient: function () {
    if (this._tickSoundTimer) {
      clearInterval(this._tickSoundTimer);
      this._tickSoundTimer = null;
    }
    this._tickToggle = false;   // 下次开始重新从「滴」起
    if (this._tickCtx) { try { this._tickCtx.stop(); } catch (e) {} }
    if (this._tockCtx) { try { this._tockCtx.stop(); } catch (e) {} }
    if (this._woodCtx) { try { this._woodCtx.stop(); } catch (e) {} }
    if (this._customCtx) { try { this._customCtx.stop(); } catch (e) {} }
  },

  _clearAll: function () {
    if (this._ticker) { clearInterval(this._ticker); this._ticker = null; }
    this._cancelImmersiveTimer();
    this._stopAmbient();
  },

  // ---------- 计时核心 ----------
  // 本轮总时长：开始/切模式/重置时快照，避免计时中改设置把进度和圆环打乱
  _totalMs: function () {
    return this._total || this._calcTotalMs();
  },

  _calcTotalMs: function () {
    const d = this.data;
    if (d.mode === 'pomodoro') return (d.resting ? d.restMin : d.pomodoroMin) * 60000;
    if (d.mode === 'countdown') return d.countdownMin * 60000;
    return 60000; // 正计时每圈 60 秒
  },

  _displayTime: function (elapsedMs) {
    const d = this.data;
    const total = this._totalMs();
    if (d.mode === 'countup') return fmtTime(Math.floor(elapsedMs / 1000));
    return fmtTime(Math.ceil((total - elapsedMs) / 1000));
  },

  // 每帧：算进度 → 重绘 → 秒数变化时才 setData（避免高频 setData）
  _tick: function () {
    const elapsed = Date.now() - this._startTs;
    this._elapsed = elapsed;
    const total = this._totalMs();
    this._progress = this.data.mode === 'countup'
      ? (elapsed % 60000) / 60000
      : Math.min(1, elapsed / total);
    this._draw();

    const text = this._displayTime(elapsed);
    if (text !== this._timeText) {
      this._timeText = text;
      this.setData({ timeText: text });
    }

    if (this.data.mode !== 'countup' && elapsed >= total && !this._endHandled) {
      this._endHandled = true;
      this._onEnd();
    }
  },

  _startTicker: function () {
    if (this._ticker) return;
    const that = this;
    this._ticker = setInterval(function () { that._tick(); }, FRAME_MS);
  },

  _start: function () {
    this._total = this._calcTotalMs();
    this._startTs = Date.now() - this._elapsed;
    this._endHandled = false;
    this.setData({ running: true, started: true, finished: false });
    this._startTicker();
    this._startAmbient();
    this._scheduleImmersive();
  },

  _pause: function () {
    if (this._ticker) { clearInterval(this._ticker); this._ticker = null; }
    this._elapsed = Date.now() - this._startTs;
    this._stopAmbient();
    this._exitImmersive();
    this.setData({ running: false });
  },

  _onEnd: function () {
    if (this._ticker) { clearInterval(this._ticker); this._ticker = null; }
    this._stopAmbient();
    this._exitImmersive();   // 结束要弹提示，先把导航和按钮还回来
    this._playDing();
    this._progress = 1;
    this._timeText = '00:00';
    this.setData({ running: false, finished: true, timeText: '00:00' }, this._draw.bind(this));

    const that = this;
    if (this.data.mode === 'pomodoro') {
      if (!this.data.resting) {
        // 番茄结束 → 问是否进入短休息，确认后自动开始
        wx.showModal({
          title: '番茄完成',
          content: '休息一下吧？',
          confirmText: '开始休息',
          cancelText: '结束',
          success: function (res) {
            if (res.confirm) {
              that._progress = 0;
              that._draw();
              that.setData({ resting: true }, function () {
                that._elapsed = 0;
                that._timeText = fmtTime(that.data.restMin * 60);
                that.setData({ timeText: that._timeText });
                that._start();
              });
            } else {
              that._backToIdle();
            }
          }
        });
      } else {
        // 短休息结束 → 回番茄待机
        wx.showModal({
          title: '休息结束',
          content: '继续专注吧。',
          showCancel: false,
          success: function () { that._backToIdle(); }
        });
      }
    } else {
      // 倒计时结束：给「重复」和「结束」两个出口，重复＝同一时长立刻再来一轮
      wx.showModal({
        title: '时间到',
        content: '倒计时结束，再来一轮吗？',
        confirmText: '重复',
        cancelText: '结束',
        success: function (res) {
          if (res.confirm) {
            that._repeatCountdown();
          } else {
            that._backToIdle();
          }
        }
      });
    }
  },

  // 重复一轮倒计时：沿用当前时长，清掉进度后立即重新开始
  _repeatCountdown: function () {
    this._elapsed = 0;
    this._endHandled = false;
    this._progress = 0;
    this._total = 0;
    this._timeText = fmtTime(this.data.countdownMin * 60);
    this._draw();
    const that = this;
    this.setData({
      running: false, started: false, finished: false, resting: false,
      timeText: this._timeText
    }, function () {
      that._start();
    });
  },

  _backToIdle: function () {
    this._exitImmersive();
    this._elapsed = 0;
    this._endHandled = false;
    this._progress = 0;
    this._total = 0;   // 清掉快照，下次开始按最新设置算
    this._draw();
    const initial = this.data.mode === 'pomodoro'
      ? fmtTime(this.data.pomodoroMin * 60)
      : (this.data.mode === 'countdown' ? fmtTime(this.data.countdownMin * 60) : '00:00');
    this._timeText = initial;
    this.setData({
      running: false, started: false, finished: false, resting: false,
      timeText: initial
    });
  },

  // ---------- 交互 ----------
  onModeTap: function (e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.mode) return;
    this._clearAll();
    this._exitImmersive();
    this._elapsed = 0;
    this._endHandled = false;
    this._progress = 0;
    this._total = 0;
    this._draw();
    const idx = Number(e.currentTarget.dataset.index);
    const initial = mode === 'pomodoro' ? fmtTime(this.data.pomodoroMin * 60)
      : (mode === 'countdown' ? fmtTime(this.data.countdownMin * 60) : '00:00');
    this._timeText = initial;
    this.setData({
      mode: mode,
      modeIndex: isFinite(idx) && idx >= 0 && idx < MODES.length ? idx : 0,
      running: false, started: false, finished: false, resting: false,
      timeText: initial
    });
  },

  onTogglePlay: function () {
    if (this.data.running) { this._askStop(); return; }
    if (this.data.mode === 'countdown' && this.data.finished) this._backToIdle();
    this._start();
  },

  // 停止前二次确认：按钮就在手指落点上，误触概率不低
  _askStop: function () {
    const that = this;
    this._cancelImmersiveTimer();   // 弹窗期间别让界面在背后淡出
    wx.showModal({
      title: '停止计时',
      content: '计时会停下，进度保留，随时可以继续。',
      confirmText: '停止',
      cancelText: '继续',
      success: function (res) {
        if (res.confirm) {
          that._pause();
        } else if (that.data.running) {
          that._scheduleImmersive();   // 选了继续，重新开始沉浸倒计时
        }
      }
    });
  },

  onReset: function () {
    if (this.data.running) { this._askReset(); return; }
    this._clearAll();
    this._backToIdle();
  },

  // 重置＝把进度清零，比暂停更“破坏”，运行中同样先确认
  _askReset: function () {
    const that = this;
    this._cancelImmersiveTimer();
    wx.showModal({
      title: '重置计时',
      content: '本轮进度会清零，确定吗？',
      confirmText: '重置',
      cancelText: '取消',
      success: function (res) {
        if (res.confirm) {
          that._clearAll();
          that._backToIdle();
        } else if (that.data.running) {
          that._scheduleImmersive();
        }
      }
    });
  },

  onToggleSettings: function () {
    // 打开面板说明用户在操作，别在 3 秒后盖一层沉浸层上来
    this._cancelImmersiveTimer();
    this.setData({ settingsOpen: !this.data.settingsOpen, soundOpen: false });
  },

  onToggleSound: function () {
    this._cancelImmersiveTimer();
    this.setData({ soundOpen: !this.data.soundOpen, settingsOpen: false });
  },

  onCloseSheets: function () {
    this.setData({ settingsOpen: false, soundOpen: false });
    // 面板收起＝操作结束，重新开始沉浸倒计时（计时仍在跑才需要）
    if (this.data.running) this._scheduleImmersive();
  },

  // 倒计时时长：5..60 选整档，选「自定义」则输入任意分钟
  onCountdownChange: function (e) {
    const idx = Number(e.detail.value);
    if (idx === COUNTDOWN_CUSTOM_INDEX) { this._askCustomCountdown(); return; }
    if (!COUNTDOWN_OPTIONS[idx]) return;
    this._applyCountdown((idx + 1) * 5, idx);
  },

  _askCustomCountdown: function () {
    const that = this;
    wx.showModal({
      title: '自定义倒计时',
      content: '请输入分钟数（1-600）',
      editable: true,
      placeholderText: '例如 7',
      success: function (res) {
        if (!res.confirm) return;
        const n = Math.round(Number(String(res.content || '').trim()));
        if (!isFinite(n) || n < RANGE.countdown[0] || n > RANGE.countdown[1]) {
          wx.showToast({ title: '请输入 1-600 的分钟数', icon: 'none' });
          return;
        }
        that._applyCountdown(n, countdownIndexOf(n));
      }
    });
  },

  _applyCountdown: function (min, idx) {
    const patch = { countdownMin: min, countdownIndex: idx };
    // 没在计时：立刻把环中间的时间换成新时长；计时中只存设置，不打断当前这轮
    if (!this.data.running && this.data.mode === 'countdown') {
      patch.timeText = fmtTime(min * 60);
      patch.started = false;
      patch.finished = false;
      this._timeText = patch.timeText;
      this._elapsed = 0;
      this._endHandled = false;
      this._total = 0;
      this._progress = 0;
      this._draw();
    }
    this.setData(patch);
    this._saveSettings();
  },

  onPomodoroChange: function (e) {
    const idx = Number(e.detail.value);
    const min = idx + 1;
    const patch = { pomodoroMin: min, pomodoroIndex: idx };
    if (!this.data.running && !this.data.resting && this.data.mode === 'pomodoro') {
      patch.timeText = fmtTime(min * 60);
      patch.started = false;
      patch.finished = false;
      this._timeText = patch.timeText;
      this._elapsed = 0;
      this._endHandled = false;
      this._total = 0;
      this._progress = 0;
      this._draw();
    }
    this.setData(patch);
    this._saveSettings();
  },

  onRestChange: function (e) {
    const idx = Number(e.detail.value);
    this.setData({ restMin: idx + 1, restIndex: idx });
    this._saveSettings();
  },

  // 设置落盘：时长 + 环境音 + 自定义音频路径，下次进来在 onLoad 里读回
  _saveSettings: function () {
    const d = this.data;
    try {
      wx.setStorageSync(MINIMALIST_TIMER_SETTINGS_KEY, {
        pomodoroMin: d.pomodoroMin,
        restMin: d.restMin,
        countdownMin: d.countdownMin,
        ambient: d.ambient,
        customPath: this._customPath || ''
      });
    } catch (e) {}
  },

  onAmbientTap: function (e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.ambient) {
      this.setData({ soundOpen: false });
      if (this.data.running) this._scheduleImmersive();
      return;
    }
    if (id === 'custom' && !this._customPath) {
      this._chooseCustomAudio();
      return;
    }
    this.setData({ ambient: id }, function () {
      if (this.data.running) this._startAmbient();
      this._saveSettings();
    }.bind(this));
    this.setData({ soundOpen: false });
    if (this.data.running) this._scheduleImmersive();
  },

  _chooseCustomAudio: function () {
    const that = this;
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['mp3', 'wav', 'm4a', 'aac'],
      success: function (res) {
        const file = res.tempFiles && res.tempFiles[0];
        if (!file || !file.path) return;
        that._customPath = that._persistAudio(file.path);
        that.setData({ ambient: 'custom', soundOpen: false }, function () {
          if (that.data.running) that._startAmbient();
          that._saveSettings();
          that._scheduleImmersive();
        });
      },
      fail: function () {}
    });
  },

  /**
   * 微信里选的音频是临时文件，退出后可能被系统清理，下次进来就播不了。
   * 复制进小程序私有目录才能长期用；复制失败退回临时路径（本次会话仍可播）。
   */
  _persistAudio: function (tempPath) {
    try {
      const ext = (/\.[A-Za-z0-9]{1,5}$/.exec(tempPath) || ['.mp3'])[0];
      const dest = wx.env.USER_DATA_PATH + '/minimalist-timer-ambient' + ext;
      wx.getFileSystemManager().copyFileSync(tempPath, dest);
      return dest;
    } catch (e) {
      return tempPath;
    }
  },

  noop: function () {}
});
