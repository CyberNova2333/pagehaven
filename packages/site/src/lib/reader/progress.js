// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { isLongOffset, PROGRESS_PREFIX } from '../reading-progress.js';

// 阅读器侧的唯一进度写入入口。保留旧本机记录、标签快照及历史条目格式。
export function createReaderProgress(dataset, {
  readLocal = (key) => localStorage.getItem(key),
  writeLocal = (key, value) => localStorage.setItem(key, value),
  readTab = (key) => window.sessionStorage.getItem(key),
  writeTab = (key, value) => window.sessionStorage.setItem(key, value),
  browserHistory = history, now = () => Date.now(), visitId = () => Math.random().toString(36),
} = {}) {
  const key = PROGRESS_PREFIX + dataset.key;
  let lastCommit = null;

  function read(useTabPosition) {
    if (useTabPosition) {
      try {
        const tab = JSON.parse(readTab(key));
        if (tab && Number.isSafeInteger(tab.n) && tab.n > 0) return tab;
      } catch { /* 使用本机进度。 */ }
    }
    try {
      const saved = JSON.parse(readLocal(key));
      if (saved && (saved.url === undefined || saved.url === dataset.url)) return saved;
    } catch { /* 坏记录忽略。 */ }
    return null;
  }

  function rememberSnapshot(n, offset, bubble) {
    const position = { n, longOffset: offset };
    const previous = browserHistory.state?.pagehavenBubble;
    if (bubble && previous?.visitId) {
      position.visitId = previous.visitId;
      if (bubble.outsideView) position.bubble = bubble.id;
      if (previous.bubble !== position.bubble || (position.bubble && previous.longOffset !== offset)) {
        try { browserHistory.replaceState({ ...browserHistory.state, pagehavenBubble: position }, ''); }
        catch { /* 历史条目不可写时仍可按台词链接定位。 */ }
      }
    }
    try {
      const snapshot = JSON.stringify(position);
      if (readTab(key) !== snapshot) writeTab(key, snapshot);
    } catch { /* 标签存储不可用时仍可从本机进度恢复。 */ }
  }

  function commit(n, longOffset, { force = true, snapshot = false, bubble = null, reclaim = false } = {}) {
    const offset = longOffset || 0;
    const saved = reclaim ? read(false) : null;
    if (force || lastCommit?.n !== n || lastCommit.offset !== offset || (reclaim && (saved?.n !== n || (saved.longOffset || 0) !== offset))) {
      try {
        writeLocal(key, JSON.stringify({
          url: dataset.url, title: dataset.title, series: dataset.series, issue: dataset.issue,
          n, longOffset: offset || undefined, ts: now(),
        }));
        lastCommit = { n, offset };
      } catch { /* 下次仍可重试。 */ }
    }
    if (snapshot) rememberSnapshot(n, offset, bubble);
  }

  function revisitedBubbleOffset(target, navType) {
    let position = browserHistory.state?.pagehavenBubble;
    if (!position?.visitId) {
      try { browserHistory.replaceState({ ...browserHistory.state, pagehavenBubble: { visitId: visitId() } }, ''); }
      catch { /* 不能写入历史时照常定位台词。 */ }
      return;
    }
    if (navType !== 'reload' && navType !== 'back_forward') return;
    if (navType === 'reload') {
      try {
        const tab = JSON.parse(readTab(key));
        if (tab?.visitId === position.visitId) position = tab;
      } catch { /* 标签存储不可用时使用历史条目。 */ }
    }
    if (position?.n === target.n && position.bubble === 'p' + target.n + 'b' + target.b &&
        (position.longOffset === 0 || isLongOffset(position.longOffset))) return position.longOffset;
  }

  return { read, commit, revisitedBubbleOffset };
}
