// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 构建带编号引用的漫画剧情问答 Prompt 与零成本“复制提问包”。

const SYSTEM_PROMPT = [
  '你是漫画书库阅读助手。请严格且仅依据下方提供的新近检索漫画台词摘录回答读者问题。',
  '规则：',
  '1. 事实与剧情只能出自带编号的摘录；若摘录不足以回答，请明确说明“当前收录摘录中未提及”，禁止编造剧情、人物或链接。',
  '2. 每项结论尽量在句末用方括号标注对应出处编号，例如 [1]、[2]。',
  '3. 使用简练自然的中文作答，保留台词原意。',
].join('\n');

/**
 * @param {string} question
 * @param {object[]} chunks
 * @param {{ maxContextChars?: number }} [opts]
 */
export function buildRagPrompt(question, chunks = [], { maxContextChars = 6000 } = {}) {
  const cleanQuestion = String(question ?? '').trim();
  const citations = [];
  const blocks = [];
  let usedChars = 0;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const index = citations.length + 1;
    const pageLabel = chunk.startPage === chunk.endPage
      ? `第 ${chunk.startPage} 页`
      : `第 ${chunk.startPage}–${chunk.endPage} 页`;
    const bodyText = String(chunk.text ?? '').trim();
    const block = `[${index}] ${bodyText}`;

    if (blocks.length > 0 && usedChars + block.length + 2 > maxContextChars) break;
    const clipped = block.length > maxContextChars ? block.slice(0, maxContextChars - 1) + '…' : block;
    blocks.push(clipped);
    usedChars += clipped.length + 2;

    citations.push({
      index,
      url: chunk.url,
      chapterId: chunk.chapterId,
      seriesTitle: chunk.seriesTitle,
      chapterTitle: chunk.chapterTitle,
      pageLabel,
      snippet: bodyText.split('\n').slice(1, 3).join(' / ') || bodyText,
    });
  }

  const contextSection = blocks.length
    ? blocks.join('\n\n')
    : '（未检索到匹配的台词摘录）';

  const user = `读者问题：${cleanQuestion}\n\n漫画台词摘录：\n${contextSection}`;
  const copyText = `${SYSTEM_PROMPT}\n\n${user}`;
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];

  return { system: SYSTEM_PROMPT, user, messages, copyText, citations };
}
