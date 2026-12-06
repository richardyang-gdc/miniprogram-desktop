/**
 * 主题注册表（外观扩展点）
 *
 * 新增主题色只需在此加一项，并在 index.wxss 补一组 `.screen.theme-<值>` 规则、
 * 在 bottom-sheet/index.wxss 补一组 `.sheet-<值>` 规则。
 * 页面根节点、bottom-sheet 组件、theme feature、storage 统一按 theme 值驱动，
 * 不再写死 `theme === 'light' ? ... : ...` 的二值判断。
 */

const THEMES = [
  {
    value: 'dark', label: '深色', swatchClass: 'theme-swatch-dark',
    bg: { backgroundColor: '#0E0F13', backgroundColorTop: '#23252B', backgroundColorBottom: '#0E0F13' }
  },
  {
    value: 'light', label: '浅色', swatchClass: 'theme-swatch-light',
    bg: { backgroundColor: '#F6F3ED', backgroundColorTop: '#F6F3ED', backgroundColorBottom: '#F6F3ED' }
  }
];

const DEFAULT = THEMES[0].value;

function normalize(value) {
  for (let i = 0; i < THEMES.length; i++) {
    if (THEMES[i].value === value) return value;
  }
  return DEFAULT;
}

function get(value) {
  const v = normalize(value);
  for (let i = 0; i < THEMES.length; i++) {
    if (THEMES[i].value === v) return THEMES[i];
  }
  return THEMES[0];
}

// settingsRows 的 choice 行由注册表生成，新增主题无需改 theme.js
function settingsRows() {
  return THEMES.map(function (t, i) {
    return {
      id: 'theme-' + t.value,
      type: 'choice',
      group: 'theme',
      order: i + 1,
      value: t.value,
      label: t.label,
      swatchClass: t.swatchClass
    };
  });
}

module.exports = {
  THEMES: THEMES,
  DEFAULT: DEFAULT,
  normalize: normalize,
  get: get,
  settingsRows: settingsRows
};
