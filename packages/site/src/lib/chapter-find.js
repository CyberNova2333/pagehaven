// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { isImeKey } from './ime-key.js';
import { foldText, isSearchableQuery } from '@gallery/core/fold-text';

const GROUP_SIZE = 40;

/** 面板显隐和气泡定位由阅读器管理；此模块只负责当前章的查找、结果和导航。 */
export function mountChapterFind(reader) {
  const form = reader.querySelector('#chapter-find-form');
  if (!form) return;
  const doc = reader.ownerDocument;
  const panel = form.closest('#chapter-find-popover');
  const compactView = doc.defaultView.matchMedia('(max-width: 48rem), (hover: none)');
  const input = form.querySelector('#chapter-find-input');
  const clear = form.querySelector('#chapter-find-clear');
  const expand = form.querySelector('#chapter-find-expand');
  const count = form.querySelector('#chapter-find-count');
  const prev = form.querySelector('#chapter-find-prev');
  const next = form.querySelector('#chapter-find-next');
  const list = reader.querySelector('#chapter-find-list');
  const groups = reader.querySelector('#chapter-find-groups');
  const prevGroup = reader.querySelector('#chapter-find-group-prev');
  const nextGroup = reader.querySelector('#chapter-find-group-next');
  const status = reader.querySelector('#chapter-find-status');
  const prompt = status.textContent;
  const more = reader.querySelector('#chapter-find-more');
  const seriesLink = reader.querySelector('#chapter-find-series');
  const allLink = reader.querySelector('#chapter-find-all');
  const hasText = form.dataset.hasText === '1';

  let entries;
  let hits = [];
  let cursor = -1;
  let groupStart = 0;
  let needle;
  let revision = 0;
  let submissionRevision = 0;
  let pending;
  let normalizeText;
  let imeEnter = false;

  function updateCount() {
    count.hidden = !input.value.trim();
    count.textContent = hits.length ? (cursor + 1) + '/' + hits.length : '0';
    prev.hidden = next.hidden = hits.length <= 1;
  }

  function markCurrent() {
    for (const button of list.querySelectorAll('button[data-hit-index]')) {
      button.setAttribute('aria-current', String(Number(button.dataset.hitIndex) === cursor));
    }
  }

  function revealCurrent() {
    list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function jump(index) {
    if (!hits.length) return;
    cursor = (index + hits.length) % hits.length;
    updateCount();
    const start = cursor - cursor % GROUP_SIZE;
    if (start !== groupStart) renderGroup(start);
    else markCurrent();
    if (compactView.matches && !panel.classList.contains('browsing-hits')) {
      panel.classList.add('browsing-hits');
      // 收起软键盘，并把焦点留在仍可操作的控件上，再定位漫画气泡。
      (next.hidden ? expand : next).focus({ preventScroll: true });
    }
    reader.galleryReader.showBubble(hits[cursor].hash);
    if (!compactView.matches) revealCurrent();
  }

  function appendResult(hit, index, query) {
    const li = doc.createElement('li');
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'chapter-find-hit';
    button.dataset.hitIndex = String(index);
    const badge = doc.createElement('span');
    badge.className = 'chapter-find-page';
    badge.textContent = '第 ' + hit.page + ' 页';
    const snippet = doc.createElement('span');
    snippet.className = 'chapter-find-snippet';
    let start = hit.raw.indexOf(query);
    let length = query.length;
    if (start < 0 && hit.raw.length === hit.indexText.length) {
      const offset = hit.indexText.indexOf(needle);
      if (normalizeText(hit.raw.slice(offset, offset + needle.length)) === needle) {
        start = offset;
        length = needle.length;
      }
    }
    if (start >= 0) {
      const mark = doc.createElement('mark');
      mark.textContent = hit.raw.slice(start, start + length);
      snippet.append(hit.raw.slice(0, start), mark, hit.raw.slice(start + length));
    } else {
      // 去标点、合字等会改变偏移；无法对应原文时保留整句。
      snippet.textContent = hit.raw;
    }
    button.append(badge, snippet);
    li.append(button);
    list.append(li);
  }

  function renderGroup(start) {
    groupStart = start;
    const end = Math.min(start + GROUP_SIZE, hits.length);
    groups.hidden = hits.length <= GROUP_SIZE;
    prevGroup.disabled = start === 0;
    nextGroup.disabled = end === hits.length;
    status.textContent = groups.hidden ? '本话找到 ' + hits.length + ' 处匹配'
      : '第 ' + (start + 1) + '–' + end + ' 处，共 ' + hits.length + ' 处匹配';
    list.replaceChildren();
    list.start = start + 1;
    const query = input.value.trim();
    for (let i = start; i < end; i++) appendResult(hits[i], i, query);
    markCurrent();
    list.scrollTop = 0;
  }

  function browseGroup(start) {
    if (start < 0 || start >= hits.length) return;
    renderGroup(start);
    list.querySelector('button').focus();
  }

  async function search() {
    const current = ++revision;
    const query = input.value.trim();
    clear.hidden = !input.value;
    hits = [];
    cursor = -1;
    groupStart = 0;
    groups.hidden = true;
    list.replaceChildren();
    updateCount();
    const valid = isSearchableQuery(query);
    if (more) {
      more.hidden = !valid;
      if (valid) {
        const q = encodeURIComponent(query);
        seriesLink.href = '/search/?q=' + q + '&series=' + encodeURIComponent(form.dataset.seriesId);
        seriesLink.textContent = '在「' + form.dataset.seriesTitle + '」全作中搜索 “' + query + '” →';
        allLink.href = '/search/?q=' + q;
        allLink.textContent = '全站搜索 “' + query + '” →';
      }
    }
    if (!valid || !hasText) {
      status.textContent = !valid && query ? '请至少输入 2 个字（空格和标点不计入）。' : prompt;
      return valid && !hasText;
    }

    if (!normalizeText) {
      status.textContent = '正在加载台词检索……';
      try {
        ({ normalizeText } = await import('@gallery/core/normalize'));
      } catch {
        if (current === revision) status.textContent = '话内查找加载失败，请刷新后重试。';
        return false;
      }
      if (current !== revision) return false;
    }
    if (!entries) {
      entries = Array.from(reader.querySelectorAll('.text-layer .box'), (box) => {
        const raw = box.textContent;
        return { raw, indexText: box.dataset.tn ?? foldText(raw), hash: '#' + box.id, page: box.closest('.page').dataset.n };
      });
    }
    needle = normalizeText(query);
    hits = entries.filter((entry) => entry.indexText.includes(needle));
    updateCount();
    if (hits.length) {
      renderGroup(0);
    } else {
      status.textContent = more ? '本话未找到匹配，回车可在全作中搜索。' : '本话未找到匹配的台词。';
    }
    return true;
  }

  function refresh() {
    pending = search();
  }

  async function submit(direction) {
    const current = revision;
    const submission = submissionRevision;
    const completed = await pending;
    // 等待只属于当前查询和面板周期；关闭后重开或离站不能复活旧回车。
    // 加载失败也不是“查完但无匹配”，不能因此自动离开本话去全作搜索。
    if (!completed || current !== revision || submission !== submissionRevision || form.closest('[hidden]')) return;
    if (hits.length) jump(cursor < 0 && direction < 0 ? -1 : cursor + direction);
    else if (more && isSearchableQuery(input.value.trim())) form.submit();
  }

  const invalidateSubmission = () => { submissionRevision += 1; };
  panel.addEventListener('pagehaven:chapter-find-close', invalidateSubmission);
  doc.defaultView.addEventListener('pagehide', invalidateSubmission);

  list.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-hit-index]');
    if (button) jump(Number(button.dataset.hitIndex));
  });
  prevGroup.addEventListener('click', () => browseGroup(groupStart - GROUP_SIZE));
  nextGroup.addEventListener('click', () => browseGroup(groupStart + GROUP_SIZE));
  expand.addEventListener('click', () => {
    panel.classList.remove('browsing-hits');
    (list.querySelector('[aria-current="true"]') ?? input).focus();
  });
  compactView.addEventListener('change', () => {
    if (!compactView.matches && panel.classList.contains('browsing-hits')) {
      const restoreInputFocus = doc.activeElement === expand;
      panel.classList.remove('browsing-hits');
      if (restoreInputFocus) input.focus({ preventScroll: true });
      revealCurrent();
    }
  });
  input.addEventListener('input', refresh);
  clear.addEventListener('click', () => {
    input.value = '';
    refresh();
    input.focus({ preventScroll: true });
  });
  input.addEventListener('keydown', (event) => {
    // 原生隐式提交发生在按下回车和松键之间，submit 事件本身没有 isComposing。
    imeEnter = event.key === 'Enter' && isImeKey(event);
    if (event.key === 'Enter' && event.shiftKey && !imeEnter) {
      event.preventDefault();
      void submit(-1);
    }
  });
  input.addEventListener('keyup', () => { imeEnter = false; });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!imeEnter) void submit(1);
  });
  prev.addEventListener('click', () => jump(cursor <= 0 ? -1 : cursor - 1));
  next.addEventListener('keydown', (event) => {
    if (!isImeKey(event) && event.key === 'Enter' && event.shiftKey && panel.classList.contains('browsing-hits')) {
      event.preventDefault();
      jump(cursor - 1);
    }
  });
  next.addEventListener('click', () => jump(cursor + 1));
  if (input.value) refresh();
}
