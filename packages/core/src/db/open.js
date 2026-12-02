// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// SQLite Wasm 运行时与内存打开；浏览器加载器不需要建库模型和 schema。
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { asUint8 } from './bytes.js';

/** @type {Promise<import('@sqlite.org/sqlite-wasm').Sqlite3Static> | null} */
let sqlite3Promise = null;

/**
 * 初始化 wasm 模块，同一 JavaScript 运行环境只做一次，之后的调用共用同一个 promise。
 * print / printErr 置空：模块启动会往 stdout/stderr 打横幅，在构建日志与测试输出里都是噪音。
 * 初始化失败则把缓存清掉，下一次调用能重试，而不是永远拿到同一个已拒绝的 promise。
 */
export function initSqlite() {
  if (!sqlite3Promise) {
    sqlite3Promise = sqlite3InitModule({ print() {}, printErr() {} }).catch((e) => {
      sqlite3Promise = null;
      throw e;
    });
  }
  return sqlite3Promise;
}

/**
 * 把一份 sqlite 文件字节载入内存打开，供测试与函数版检索用。
 * 用 sqlite3_deserialize 而不是写进 wasm 的虚拟文件系统：不经过任何 VFS，Node 与浏览器行为一致。
 * FREEONCLOSE 让 sqlite 在关库时释放这段 wasm 内存；RESIZEABLE 允许之后写入（测试里改数据用）。
 *
 * 打开成功只保证「不是乱字节」：deserialize 不看内容，这里碰一下 sqlite_master 只读到第 1 页
 * 附近，整体截断也在这一步暴露；但中间某页坏掉的文件照样能开，要到查到那一页才报 SQLITE_CORRUPT。
 * 构建期刚导出、或整份载入后要长期查的场景传 verify: true，跑一遍 PRAGMA quick_check 把每一页
 * 都走到（全库扫描，与库大小成正比，默认关）。浏览器分块路径不需要——它逐块比 sha256。
 *
 * @param {Uint8Array | ArrayBuffer} bytes
 * @param {{verify?: boolean}} [opts]
 * @returns {Promise<import('@sqlite.org/sqlite-wasm').Database>}  用完记得 close()
 */
export async function openGalleryDb(bytes, { verify = false } = {}) {
  const u8 = asUint8(bytes);
  const sqlite3 = await initSqlite();
  const { capi, wasm } = sqlite3;
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  try {
    const p = wasm.allocFromTypedArray(u8);
    const rc = capi.sqlite3_deserialize(
      db.pointer,
      'main',
      p,
      u8.byteLength,
      u8.byteLength,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
    );
    if (rc !== 0) throw new Error(`sqlite3_deserialize 失败：${capi.sqlite3_js_rc_str(rc)}`);
    // deserialize 只接管内存、不看内容：给它一段乱字节也返回成功，要到第一条查询才报
    // SQLITE_NOTADB。这里先碰一下 schema，让「根本不是 sqlite」在打开时就暴露，而不是留给调用方。
    db.selectValue('SELECT count(*) FROM sqlite_master');
    if (verify) {
      // 坏页会让 quick_check 直接抛 SQLITE_CORRUPT；较轻的问题（索引与表对不上等）则以文字行返回
      const problems = db.selectValues('PRAGMA quick_check').filter((r) => r !== 'ok');
      if (problems.length) throw new Error(`sqlite 文件校验未通过（quick_check）：${problems.join('；')}`);
    }
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
