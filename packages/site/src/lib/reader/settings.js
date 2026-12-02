// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { parseHash, clampPage } from './navigation.js';
import { isLongOffset } from '../reading-progress.js';

const SETTINGS_KEY = 'gallery:reader:settings';

export function isReaderMode(value) {
  return value === 'single' || value === 'long' || value === 'double';
}
export function isReaderFit(value) {
  return value === 'screen' || value === 'width';
}

// 仅返回初始偏好与本次访问的续读标记；长期状态仍由运行时持有。
export function loadReaderSettings({
  resumeInLongMode, location, total, chapterUrl, readSavedProgress,
  read = () => localStorage.getItem(SETTINGS_KEY),
}) {
  const settings = { mode: 'single', dir: 'ltr', fit: 'screen', brightness: 100 };
  try {
    const saved = JSON.parse(read() || '{}');
    if (isReaderMode(saved.mode)) settings.mode = saved.mode;
    else if (resumeInLongMode) settings.mode = 'long';
    else if (location.search === '?resume') {
      const target = parseHash(location.hash);
      const progress = readSavedProgress(false);
      if (target && target.b === null && target.n === clampPage(target.n, total) && progress?.url === chapterUrl
        && progress.n === target.n && isLongOffset(progress.longOffset)) {
        settings.mode = 'long';
        // 新设备首次续读只在本次访问使用长条模式，不写入长期偏好。
        resumeInLongMode = true;
      }
    }
    if (saved.dir === 'ltr' || saved.dir === 'rtl') settings.dir = saved.dir;
    if (isReaderFit(saved.fit)) settings.fit = saved.fit;
    if (typeof saved.brightness === 'number') settings.brightness = saved.brightness;
  } catch { /* 坏设置或不可用的存储用默认值。 */ }
  return { settings, resumeInLongMode };
}

export function saveReaderSettings(settings, write = (value) => localStorage.setItem(SETTINGS_KEY, value)) {
  try { write(JSON.stringify(settings)); } catch { /* 隐私模式写不进去就算了。 */ }
}

// 只负责设置控件和 DOM 呈现，不拥有阅读状态，也不发起导航。
export function createSettingsControls(reader) {
  const longTools = document.getElementById('long-tools');
  const longJump = document.getElementById('long-jump');
  const longPanel = document.getElementById('long-jump-panel');
  const bookmarksEl = document.getElementById('reader-bookmarks');
  const findBtn = document.getElementById('chapter-find-btn');
  const findToolbar = findBtn?.parentNode;
  const modeBtns = [
    { mode: 'single', el: document.getElementById('mode-single') },
    { mode: 'double', el: document.getElementById('mode-double') },
    { mode: 'long', el: document.getElementById('mode-long') },
  ];
  const fitBtn = document.getElementById('fit-btn');
  const settingsPanel = document.getElementById('settings');
  const brightness = document.getElementById('brightness');

  function render(settings) {
    // 长条模式自行恢复图内位置，避免浏览器在 pageshow 后又滚到旧布局的像素坐标。
    if ('scrollRestoration' in history) history.scrollRestoration = settings.mode === 'long' ? 'manual' : 'auto';
    reader.classList.remove('mode-single', 'mode-long', 'mode-double', 'fit-screen', 'fit-width');
    reader.classList.add('mode-' + settings.mode);
    reader.classList.add('fit-' + settings.fit);
    if (settings.mode !== 'long' && longJump) longJump.open = false;
    if (findBtn && longTools) {
      var findControls = settings.mode === 'long' && !document.body?.classList.contains('reader-mobile') ? longTools : findToolbar;
      if (findBtn.parentNode !== findControls) findControls.prepend(findBtn);
    }
    // 共用同一个书签编辑器，切换模式时保留事件监听、备注草稿和目标页。
    if (bookmarksEl && longPanel) {
      var useLongPanel = settings.mode === 'long' && !document.body?.classList.contains('reader-mobile');
      if (useLongPanel && bookmarksEl.parentNode !== longPanel) longPanel.appendChild(bookmarksEl);
      else if (!useLongPanel && bookmarksEl.parentNode === longPanel) reader.insertBefore(bookmarksEl, longTools);
    }
    reader.classList.toggle('rtl', settings.dir === 'rtl');
    reader.style.setProperty('--reader-brightness', String(settings.brightness / 100));
    if (brightness) brightness.value = String(settings.brightness);
    var modeInput = settingsPanel.querySelector('input[name="reader-mode"][value="' + (settings.preferredMode || settings.mode) + '"]');
    if (modeInput) modeInput.checked = true;
    var fitInput = settingsPanel.querySelector('input[name="reader-fit"][value="' + settings.fit + '"]');
    if (fitInput) fitInput.checked = true;
    var dirInput = settingsPanel.querySelector('input[name="reader-dir"][value="' + settings.dir + '"]');
    if (dirInput) dirInput.checked = true;
    modeBtns.forEach(function (item) {
      if (item.el) item.el.setAttribute('aria-pressed', String(item.mode === (settings.preferredMode || settings.mode)));
    });
    if (fitBtn) {
      var isScreen = settings.fit === 'screen';
      fitBtn.setAttribute('aria-pressed', String(isScreen));
      fitBtn.textContent = isScreen ? '适应屏幕' : '适应宽度';
    }
  }

  function bindModeButtons({ getFit, setMode, setFit }) {
    modeBtns.forEach(({ mode, el }) => {
      if (el) el.addEventListener('click', () => setMode(mode));
    });
    if (fitBtn) fitBtn.addEventListener('click', () => setFit(getFit() === 'screen' ? 'width' : 'screen'));
  }

  function bindPreferenceInputs({ setMode, setFit, setDirection, setBrightness, previewBrightness }) {
    settingsPanel.addEventListener('change', (event) => {
      const target = event.target;
      if (target.name === 'reader-mode') setMode(target.value);
      else if (target.name === 'reader-fit') setFit(target.value);
      else if (target.name === 'reader-dir') setDirection(target.value);
      else if (target.id === 'brightness') setBrightness(Number(target.value));
    });
    if (brightness) brightness.addEventListener('input', () => previewBrightness(Number(brightness.value)));
  }

  function renderBrightness(value) {
    reader.style.setProperty('--reader-brightness', String(value / 100));
  }

  return { render, renderBrightness, bindModeButtons, bindPreferenceInputs };
}
