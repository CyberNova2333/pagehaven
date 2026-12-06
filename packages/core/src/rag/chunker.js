// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 漫画剧情滑动窗口切块与多词查询抽取（纯 Web 标准，不依赖 Node）。
import { normalizeText } from '../normalize.js';
import { isRouteId } from '../route-id.js';
import { formatPageAnnotation } from '../schema.js';
import { boxesInReadingOrder } from '../text-anchors.js';

const STOP_PHRASES = [
  '请问一下', '请问', '帮我找一下', '帮我找', '帮我查一下', '帮我查', '找一下', '查一下',
  '为什么', '怎么样', '怎么回事', '在哪里', '哪一话', '第几话', '哪一页', '有没有',
  '是什么', '什么是', '发生了什么', '发生什么', '什么时候', '如何', '哪里', '哪个', '哪些',
  '怎么', '什么', '关于', '剧情', '提到', '说过', '出现', '时候', '觉得', '知道',
];

const STOP_WORDS_EN = new Set([
  'what', 'where', 'when', 'which', 'who', 'whom', 'whose', 'why', 'how',
  'does', 'did', 'do', 'is', 'are', 'was', 'were', 'the', 'and', 'for', 'with',
  'about', 'from', 'that', 'this', 'have', 'has', 'had', 'chapter', 'page', 'manga',
]);

const SPLIT_RE = /[\s\p{P}\p{S}]+/u;
const HAN_OR_KANA_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const LATIN_WORD_RE = /[a-z0-9]{2,}/g;
const STOP_SINGLE_ZH = /[吗呢啊吧嘛哦呀嘛的了是在有和与及着过把被给对从到向里中]/g;

function validateChapterIdentity(chapter) {
  const parts = typeof chapter?.key === 'string' ? chapter.key.split('/') : [];
  if (parts.length !== 3 || !parts.every(isRouteId) || parts[0] !== chapter.seriesId || `${parts[0]}/${parts[1]}` !== `${chapter.seriesId}/${chapter.issueId}`) {
    throw new Error(`剧情切块中的章节标识无效：${chapter?.key}`);
  }
}

function pageLines(page) {
  const ordered = boxesInReadingOrder(page);
  const items = [];
  for (const box of ordered) {
    const text = typeof box.t === 'string' ? box.t.trim() : '';
    if (!text && !box.tn) continue;
    items.push({ pageN: page.n, boxI: box.i, text: text || box.tn, tn: box.tn || normalizeText(text) });
  }
  return items;
}

/**
 * 按作品/期/话顺序生成不跨话的剧情滑动窗口，保留首个有效气泡锚点 `#p<n>b<i>` 与页面内全部引用。
 *
 * @param {import('../model.js').Gallery} gallery
 * @param {{ windowPages?: number, windowStride?: number, maxChunkChars?: number }} [opts]
 */
export function buildStoryChunks(gallery, { windowPages = 2, windowStride = 1, maxChunkChars = 1200 } = {}) {
  if (!Number.isInteger(windowPages) || windowPages < 1 || windowPages > 5) {
    throw new RangeError(`windowPages 必须是 1–5 之间的整数，收到 ${windowPages}`);
  }
  if (!Number.isInteger(windowStride) || windowStride < 1 || windowStride > windowPages) {
    throw new RangeError(`windowStride 必须是 1–${windowPages} 之间的整数，收到 ${windowStride}`);
  }
  if (!Number.isInteger(maxChunkChars) || maxChunkChars < 100) {
    throw new RangeError(`maxChunkChars 必须是至少 100 的整数，收到 ${maxChunkChars}`);
  }

  const chunks = [];
  for (const series of gallery?.series ?? []) {
    for (const issue of series.issues ?? []) {
      const issueKey = `${series.id}/${issue.id}`;
      for (const chapter of issue.chapters ?? []) {
        validateChapterIdentity(chapter);
        const pages = [...(chapter.pages ?? [])].sort((a, b) => a.n - b.n);
        if (pages.length === 0) continue;

        const seenRanges = new Set();
        for (let start = 0; start < pages.length; start += windowStride) {
          const end = Math.min(pages.length, start + windowPages);
          const slice = pages.slice(start, end);
          const startPage = slice[0].n;
          const endPage = slice[slice.length - 1].n;
          const rangeKey = `${startPage}-${endPage}`;
          if (seenRanges.has(rangeKey)) continue;
          seenRanges.add(rangeKey);

          const pageItems = [];
          for (const page of slice) {
            for (const item of pageLines(page)) pageItems.push({ kind: 'line', ...item });
            const annText = formatPageAnnotation(page.annotation);
            if (annText) {
              pageItems.push({ kind: 'ann', pageN: page.n, text: annText });
            }
          }
          if (pageItems.length === 0) continue;

          const pageLabel = startPage === endPage ? `第 ${startPage} 页` : `第 ${startPage}–${endPage} 页`;
          const header = `[${series.title} | ${issue.title} | ${chapter.title} | ${pageLabel}]`;
          const bodyParts = [];
          const usedRefs = [];
          const usedAnnotations = [];
          let totalChars = header.length;

          for (const item of pageItems) {
            const line = item.kind === 'ann' ? `p${item.pageN} [画面]: ${item.text}` : `p${item.pageN}: ${item.text}`;
            const nextLen = totalChars + 1 + line.length;
            if (usedRefs.length + usedAnnotations.length > 0 && nextLen > maxChunkChars) break;
            bodyParts.push(line);
            if (item.kind === 'ann') usedAnnotations.push({ pageN: item.pageN, text: item.text });
            else usedRefs.push({ pageN: item.pageN, boxI: item.boxI, text: item.text });
            totalChars = nextLen;
          }

          const firstBox = usedRefs[0] ?? null;
          const firstAnn = usedAnnotations[0] ?? null;
          if (!firstBox && !firstAnn) continue;
          const firstBoxPageN = firstBox ? firstBox.pageN : firstAnn.pageN;
          const firstBoxI = firstBox ? firstBox.boxI : null;
          const url = firstBox
            ? `/${chapter.key}/#p${firstBox.pageN}b${firstBox.boxI}`
            : `/${chapter.key}/#p${firstAnn.pageN}`;
          const text = `${header}\n${bodyParts.join('\n')}`;
          const textNorm = normalizeText(
            `${series.title} ${chapter.title} ${[...usedRefs.map((r) => r.text), ...usedAnnotations.map((a) => a.text)].join(' ')}`,
          );
          if (!textNorm) continue;

          chunks.push({
            id: `${chapter.key}#p${startPage}-${endPage}`,
            seriesId: series.id,
            seriesTitle: series.title,
            issueId: issueKey,
            issueTitle: issue.title,
            issueNumber: issue.number,
            chapterId: chapter.key,
            chapterTitle: chapter.title,
            chapterNumber: chapter.number,
            startPage,
            endPage,
            firstBoxPageN,
            firstBoxI,
            url,
            text,
            textNorm,
            boxRefs: usedRefs,
            annotationRefs: usedAnnotations,
          });
          if (end === pages.length) break;
        }
      }
    }
  }
  return chunks;
}

function stripQuestionFiller(segment) {
  let out = segment;
  for (const phrase of STOP_PHRASES) out = out.replaceAll(phrase, ' ');
  return out.replace(STOP_SINGLE_ZH, ' ');
}

/**
 * 从自然语言问题提取适合 FTS5 trigram / LIKE 的查询词，按长词优先排序，上限 `maxTerms` 词，每词至少 2 码位。
 *
 * @param {string} rawQuery
 * @param {{ maxTerms?: number }} [opts]
 * @returns {{ term: string, length: number, exact: boolean, weight: number }[]}
 */
export function extractQueryTerms(rawQuery, { maxTerms = 16 } = {}) {
  const input = String(rawQuery ?? '').trim();
  if (!input) return [];

  const exactSegments = [];
  for (const seg of input.split(SPLIT_RE)) {
    for (const part of stripQuestionFiller(seg).split(/\s+/)) {
      const cleaned = normalizeText(part);
      if ([...cleaned].length >= 2) exactSegments.push(cleaned);
    }
    const rawNorm = normalizeText(seg);
    if ([...rawNorm].length >= 2 && [...rawNorm].length <= 12 && !exactSegments.includes(rawNorm)) {
      exactSegments.push(rawNorm);
    }
  }

  const candidates = new Map();
  const add = (term, exact, bonus = 0) => {
    const len = [...term].length;
    if (len < 2 || STOP_WORDS_EN.has(term)) return;
    const weight = (exact ? 5 : 2) + Math.min(3, len) + bonus;
    const prev = candidates.get(term);
    if (!prev || weight > prev.weight) {
      candidates.set(term, { term, length: len, exact, weight });
    }
  };

  for (const seg of exactSegments) {
    for (const word of seg.match(LATIN_WORD_RE) ?? []) add(word, true);
    for (const cjk of seg.match(HAN_OR_KANA_RE) ?? []) {
      const chars = [...cjk];
      if (chars.length <= 8) add(cjk, true);
      if (chars.length >= 3) {
        // 优先保留 3 字 FTS5 trigram 与 2 字核心词，避免 4 字滑窗挤占配额。
        for (const size of [3, 2]) {
          if (chars.length <= size) continue;
          const bonus = size === 2 ? 0.5 : 0.25;
          for (let i = 0; i <= chars.length - size; i++) {
            add(chars.slice(i, i + size).join(''), false, bonus);
          }
        }
      } else if (chars.length === 2) {
        add(cjk, true);
      }
    }
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}a-z0-9]/u.test(seg)) {
      add(seg, true);
    }
  }

  if (candidates.size === 0) {
    const fallback = normalizeText(input);
    const len = [...fallback].length;
    if (len >= 2) add(fallback, true);
  }

  return [...candidates.values()]
    .sort((a, b) => b.weight - a.weight || b.length - a.length || a.term.localeCompare(b.term))
    .slice(0, maxTerms);
}
