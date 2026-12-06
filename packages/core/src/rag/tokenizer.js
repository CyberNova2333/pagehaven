// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 纯 JS WordPiece 分词器：供自托管 ONNX BERT/BGE 文本嵌入模型使用，无外部依赖。

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3400-\u4dbf\uf900-\ufaff]/u;
const PUNCT_OR_SYMBOL_RE = /[\p{P}\p{S}]/u;

function basicClean(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/\p{Cc}/gu, ' ')
    .toLowerCase();
}

function stripCombiningMarks(token) {
  return token.normalize('NFD').replace(/\p{Mn}+/gu, '').normalize('NFC');
}

function basicTokenize(text) {
  const cleaned = basicClean(text);
  const spaced = [];
  for (const ch of cleaned) {
    if (CJK_CHAR_RE.test(ch) || PUNCT_OR_SYMBOL_RE.test(ch)) {
      spaced.push(' ', ch, ' ');
    } else {
      spaced.push(ch);
    }
  }
  return spaced
    .join('')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => (CJK_CHAR_RE.test(tok) ? tok : stripCombiningMarks(tok)))
    .filter(Boolean);
}

/**
 * 解析标准 BERT `vocab.txt`。
 * @param {string} vocabText
 */
export function parseVocabTxt(vocabText) {
  const lines = String(vocabText ?? '').split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const vocab = new Map();
  for (let i = 0; i < lines.length; i++) {
    const token = lines[i];
    if (token !== '' && !vocab.has(token)) vocab.set(token, i);
  }
  if (!vocab.has('[UNK]') || !vocab.has('[CLS]') || !vocab.has('[SEP]')) {
    throw new Error('vocab.txt 缺少必要的 [UNK]、[CLS] 或 [SEP] 词元');
  }
  return vocab;
}

export class WordPieceTokenizer {
  #vocab;
  #unkId;
  #clsId;
  #sepId;
  #padId;
  #maxInputCharsPerWord;

  constructor(vocabTextOrMap, { maxInputCharsPerWord = 100 } = {}) {
    this.#vocab = vocabTextOrMap instanceof Map ? vocabTextOrMap : parseVocabTxt(vocabTextOrMap);
    this.#unkId = this.#vocab.get('[UNK]');
    this.#clsId = this.#vocab.get('[CLS]');
    this.#sepId = this.#vocab.get('[SEP]');
    this.#padId = this.#vocab.get('[PAD]') ?? 0;
    this.#maxInputCharsPerWord = maxInputCharsPerWord;
  }

  get padId() {
    return this.#padId;
  }

  #wordpiece(word) {
    const chars = [...word];
    if (chars.length > this.#maxInputCharsPerWord) return ['[UNK]'];
    const subTokens = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length;
      let matched = null;
      while (start < end) {
        const piece = chars.slice(start, end).join('');
        const cand = start > 0 ? `##${piece}` : piece;
        if (this.#vocab.has(cand)) {
          matched = cand;
          break;
        }
        end -= 1;
      }
      if (matched === null) return ['[UNK]'];
      subTokens.push(matched);
      start = end;
    }
    return subTokens;
  }

  /**
   * 编码为适合 ONNX Runtime `input_ids` / `attention_mask` / `token_type_ids` 的 `BigInt64Array`。
   * @param {string} text
   * @param {{ maxTokens?: number }} [opts]
   */
  encode(text, { maxTokens = 256 } = {}) {
    if (!Number.isInteger(maxTokens) || maxTokens < 4) {
      throw new RangeError(`maxTokens 至少为 4，收到 ${maxTokens}`);
    }
    const maxPieces = maxTokens - 2;
    const pieces = [];
    for (const token of basicTokenize(text)) {
      for (const piece of this.#wordpiece(token)) {
        pieces.push(piece);
        if (pieces.length >= maxPieces) break;
      }
      if (pieces.length >= maxPieces) break;
    }
    const tokens = ['[CLS]', ...pieces, '[SEP]'];
    const len = tokens.length;
    const inputIds = new BigInt64Array(len);
    const attentionMask = new BigInt64Array(len);
    const tokenTypeIds = new BigInt64Array(len);
    for (let i = 0; i < len; i++) {
      inputIds[i] = BigInt(this.#vocab.get(tokens[i]) ?? this.#unkId);
      attentionMask[i] = 1n;
      tokenTypeIds[i] = 0n;
    }
    return {
      inputIds,
      attentionMask,
      tokenTypeIds,
      tokens,
      clsId: this.#clsId,
      sepId: this.#sepId,
    };
  }
}
