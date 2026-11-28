// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { isImeKey } from './ime-key.js';
import { createBookmarkStore, FAVORITES_PREFIX, NOTE_PREFIX, MAX_NOTE_LENGTH } from './bookmarks.js';
import { readLibraryCatalog } from './library-controls.js';
import { createStorageRefresh } from './storage-refresh.js';

const PAGE_SIZE = 50;

/** 页书签独立于作品书架；只把当前目录中的收藏呈现为站内页码链接。 */
export function mountBookmarkLibrary(root, options = {}) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const store = options.store ?? createBookmarkStore({ getStorage: () => win.localStorage });
  const list = root.querySelector('#bookmark-list');
  const empty = root.querySelector('#bookmark-empty');
  const filter = root.querySelector('#bookmark-filter');
  const search = root.querySelector('#bookmark-search');
  const count = root.querySelector('#bookmark-count');
  const storageNote = root.querySelector('#bookmark-storage-note');
  const feedback = root.querySelector('#bookmark-feedback');
  const pending = root.querySelector('#bookmark-pending');
  const retry = root.querySelector('#bookmark-retry');
  const discard = root.querySelector('#bookmark-discard');
  const more = root.querySelector('#bookmark-more');
  const editor = root.querySelector('#bookmark-editor');
  const editorTitle = root.querySelector('#bookmark-editor-title');
  const note = root.querySelector('#library-bookmark-note');
  const save = root.querySelector('#bookmark-save');
  const cancel = root.querySelector('#bookmark-cancel');
  let catalog;
  try { catalog = readLibraryCatalog(doc.getElementById('library-catalog')); }
  catch { empty.textContent = '书签目录暂时无法读取，请刷新页面重试。'; return; }
  let rows = [];
  let matches = [];
  let limit = PAGE_SIZE;
  let editing = null;
  let writing = false;
  let destroyed = false;
  const storageRefresh = createStorageRefresh(win, () => refresh());
  const element = (tag, text, className) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const rowId = (row) => `${row.chapter.key}/p${row.n}`;
  function saveReturnPoint(point) {
    try { win.history.replaceState({ ...win.history.state, pagehavenBookmarkResult: point }, ''); }
    catch { /* 历史记录不可写时，书签仍使用原生链接打开。 */ }
  }
  function clearReturnPoint() {
    if (win.history?.state?.pagehavenBookmarkResult) saveReturnPoint(null);
  }
  function onClick(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const link = event.target.closest?.('a');
    if (link?.dataset.bookmarkAction === 'read' && list.contains(link)) {
      const id = link.closest('[data-bookmark-id]').dataset.bookmarkId;
      saveReturnPoint({ id, series: filter.value, query: search?.value ?? '', limit });
    } else clearReturnPoint();
  }
  const conflictMessage = '其他窗口已修改待保存的书签，已暂停重试，避免覆盖新记录。可点击“放弃书签未保存修改”重新读取已保存记录，再按需要编辑。';
  function limited() {
    if (pending) pending.hidden = !store.hasPending;
    storageNote.hidden = !store.limited && !store.hasConflict;
    storageNote.textContent = store.hasConflict ? conflictMessage
      : store.limited ? '浏览器存储受限，未保存的书签修改仅在当前页面临时保留。' : '';
  }
  function focusRow(id, action, revealFallback = false) {
    const target = [...list.querySelectorAll('[data-bookmark-id]')].find((item) => item.dataset.bookmarkId === id);
    const control = target?.querySelector(`[data-bookmark-action="${action}"]`);
    const targetControl = control ?? (search?.value.trim() ? search : filter);
    targetControl.focus({ preventScroll: true });
    // 显式关闭编辑器后让回退焦点可见；外部刷新不主动拉动页面。
    if (!control && revealFallback) targetControl.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    return targetControl;
  }
  function closeEditor() {
    const id = editing ? rowId(editing) : null;
    editing = null;
    editor.hidden = true;
    if (id) focusRow(id, 'edit', true);
  }
  function perform(action, message) {
    writing = true;
    let result;
    try { result = action(); } finally { writing = false; }
    refresh();
    feedback.textContent = result.conflict ? conflictMessage : result.persisted ? message
      : '书签修改未能完整保存，仅在当前页面临时保留；离开或刷新后可能丢失。';
  }
  function card(row) {
    const item = element('li', undefined, 'bookmark-row card card-pad');
    item.dataset.bookmarkId = rowId(row);
    const heading = element('h3');
    const read = element('a', `${row.series.title} · ${row.chapter.title} · 第 ${row.n} 页`);
    read.dataset.bookmarkAction = 'read';
    read.href = `${row.chapter.url}#p${row.n}`;
    heading.append(read);
    item.append(heading, element('p', row.issue.title, 'muted'));
    if (row.note) item.append(element('p', row.note, 'bookmark-body'));
    const actions = element('div', undefined, 'library-item-actions');
    const edit = element('button', row.note ? '编辑备注' : '添加备注', 'btn');
    edit.type = 'button';
    edit.dataset.bookmarkAction = 'edit';
    edit.addEventListener('click', () => {
      // 切换目标前保留正在编辑的草稿；保存或取消后再选择另一条。
      if (editing === null) {
        editing = row;
        editorTitle.textContent = `${row.series.title} · ${row.chapter.title} · 第 ${row.n} 页`;
        note.value = row.note;
        editor.hidden = false;
      }
      note.focus();
    });
    const remove = element('button', '移除书签', 'btn');
    remove.type = 'button';
    remove.dataset.bookmarkAction = 'remove';
    remove.setAttribute('aria-label', `移除${row.series.title}第 ${row.n} 页书签`);
    remove.addEventListener('click', () => {
      if (editing && rowId(editing) === rowId(row)) { editing = null; editor.hidden = true; }
      perform(() => store.remove(row.chapter.key, row.chapter.pages, row.n), '已移除书签，阅读进度和作品收藏仍会保留。');
      filter.focus({ preventScroll: true });
    });
    actions.append(edit, remove);
    item.append(actions);
    return item;
  }
  function appendBatch() {
    list.append(...matches.slice(list.children.length, limit).map(card));
    count.textContent = `共 ${rows.length} 个书签 · 显示 ${list.children.length} / ${matches.length} 个`;
    more.hidden = list.children.length >= matches.length;
  }
  function render(returnId) {
    const active = doc.activeElement;
    const activeRow = list.contains(active) ? active.closest('[data-bookmark-id]') : null;
    const focusedId = returnId ?? activeRow?.dataset.bookmarkId;
    const focusedAction = returnId ? 'read' : active?.dataset.bookmarkAction;
    const query = (search?.value ?? '').trim().normalize('NFKC').toLowerCase();
    matches = rows.filter((row) => (!filter.value || row.series.id === filter.value) && row.searchText.includes(query));
    const focusedIndex = focusedId ? matches.findIndex((row) => rowId(row) === focusedId) : -1;
    if (focusedIndex >= limit) limit = Math.ceil((focusedIndex + 1) / PAGE_SIZE) * PAGE_SIZE;
    list.replaceChildren();
    appendBatch();
    list.hidden = matches.length === 0;
    empty.hidden = matches.length > 0;
    empty.textContent = rows.length ? query ? '没有匹配的书签。试试其他关键词，或调整作品筛选。'
      : '这部作品还没有页码书签。可选择其他作品，或在阅读页收藏。'
      : '还没有页码书签。在阅读页点击“收藏当前页”，以后可从这里快速回到喜欢的画面。';
    limited();
    if (focusedId && focusedAction) {
      const control = focusRow(focusedId, focusedAction);
      if (returnId) control.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }
  function refresh(returnId) {
    storageRefresh.cancel();
    if (destroyed) return;
    rows = catalog.flatMap((series) => series.issues.flatMap((issue) => issue.chapters.flatMap((chapter) =>
      store.list(chapter.key, chapter.pages).map((mark) => ({
        ...mark, series, issue, chapter,
        searchText: `${series.title} ${series.authors.join(' ')} ${issue.title} ${chapter.title} ${mark.note}`.normalize('NFKC').toLowerCase(),
      })))));
    try {
      options.onSummary?.({
        bookmarks: rows.length, notes: rows.filter((row) => row.note.trim()).length,
        limited: store.limited, pending: store.hasPending,
      });
    } catch { /* 概览失效不阻断书签操作与未保存修改保护。 */ }
    render(returnId);
  }
  const onSave = () => {
    if (!editing) return;
    if (note.value.length > MAX_NOTE_LENGTH) {
      feedback.textContent = `备注最多 ${MAX_NOTE_LENGTH} 字符，请缩短后保存。`;
      note.focus();
      return;
    }
    const target = editing;
    perform(() => store.set(target.chapter.key, target.chapter.pages, target.n, note.value), `已保存第 ${target.n} 页书签和备注。`);
    closeEditor();
  };
  const onCancel = () => closeEditor();
  const onKey = (event) => {
    if (event.key !== 'Escape' || isImeKey(event)) return;
    event.preventDefault(); event.stopPropagation(); closeEditor();
  };
  const onFilter = (event) => {
    clearReturnPoint();
    limit = PAGE_SIZE;
    if (list.contains(doc.activeElement)) event.target.focus({ preventScroll: true });
    render();
  };
  const onMore = () => {
    if (more.hidden) return;
    const firstNew = list.children.length;
    limit += PAGE_SIZE;
    appendBatch();
    const read = list.children[firstNew].querySelector('[data-bookmark-action="read"]');
    read.focus({ preventScroll: true });
    read.scrollIntoView({ block: 'center', behavior: 'instant' });
  };
  const onStorage = (event) => {
    if (event.key === null || event.key?.startsWith(FAVORITES_PREFIX) || event.key?.startsWith(NOTE_PREFIX)) storageRefresh.request();
  };
  function restoreView() {
    const point = win.history?.state?.pagehavenBookmarkResult;
    if (typeof point?.id !== 'string' || typeof point.series !== 'string' || typeof point.query !== 'string'
      || !Number.isSafeInteger(point.limit) || point.limit < PAGE_SIZE) { refresh(); return; }
    filter.value = catalog.some((series) => series.id === point.series) ? point.series : '';
    if (search) search.value = point.query;
    limit = point.limit;
    refresh(point.id);
  }
  const onPageShow = (event) => event.persisted ? restoreView() : refresh();
  const onFocus = () => refresh();
  function recover(discardChanges) {
    if (destroyed) return;
    if (editing) {
      feedback.textContent = '请先保存或取消正在编辑的备注，再处理未保存修改。';
      note.focus();
      return;
    }
    if (discardChanges) {
      writing = true;
      try { store.discardPending(); } finally { writing = false; }
      refresh();
      feedback.textContent = '已放弃本页未保存的书签修改，重新显示浏览器中已保存的记录。';
    } else perform(() => store.retryPending(), '本页书签修改已保存。');
    if (!store.hasPending) {
      const target = search ?? filter;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    }
  }
  const onRetry = () => recover(false);
  const onDiscard = () => recover(true);
  const unsubscribe = store.subscribe(() => { if (!writing) refresh(); });
  filter.addEventListener('change', onFilter);
  search?.addEventListener('input', onFilter);
  retry?.addEventListener('click', onRetry);
  discard?.addEventListener('click', onDiscard);
  more.addEventListener('click', onMore);
  save.addEventListener('click', onSave);
  cancel.addEventListener('click', onCancel);
  editor.addEventListener('keydown', onKey);
  win.addEventListener('click', onClick);
  win.addEventListener('storage', onStorage);
  win.addEventListener('pageshow', onPageShow);
  win.addEventListener('focus', onFocus);
  root.querySelector('[data-bookmark-toolbar]').hidden = false;
  restoreView();
  return {
    get hasPending() { return store.hasPending; },
    get isEditing() { return Boolean(editing); },
    destroy() {
      destroyed = true;
      storageRefresh.destroy();
      unsubscribe();
      filter.removeEventListener('change', onFilter);
      search?.removeEventListener('input', onFilter);
      retry?.removeEventListener('click', onRetry);
      discard?.removeEventListener('click', onDiscard);
      more.removeEventListener('click', onMore);
      save.removeEventListener('click', onSave);
      cancel.removeEventListener('click', onCancel);
      editor.removeEventListener('keydown', onKey);
      win.removeEventListener('click', onClick);
      win.removeEventListener('storage', onStorage);
      win.removeEventListener('pageshow', onPageShow);
      win.removeEventListener('focus', onFocus);
    },
  };
}
