// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

/**
 * 有效查询才调用：数据库与查询模块独立加载，成功后把数据库所有权交给调用方。
 * 任一分支失败或页面销毁，都只取消本次尝试并关闭本次数据库，不影响共享 Wasm。
 */
export async function loadSearchResources({ config, fetchImpl, signal }, {
  importWhole = () => import('./whole.js'),
  importQuery = () => import('./query.js'),
} = {}) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const attemptSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let pendingDb = null;
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const releaseDb = () => {
    const db = pendingDb;
    pendingDb = null;
    db?.close();
  };
  const onAbort = () => {
    releaseDb();
    rejectAbort(attemptSignal.reason);
  };
  attemptSignal.addEventListener('abort', onAbort, { once: true });

  const database = Promise.resolve().then(importWhole).then(async ({ loadWholeDb }) => {
    attemptSignal.throwIfAborted();
    const { db } = await loadWholeDb({ config, fetchImpl, signal: attemptSignal });
    if (attemptSignal.aborted) {
      db.close();
      attemptSignal.throwIfAborted();
    }
    pendingDb = db;
    return db;
  });
  try {
    const [db, { queryLines }] = await Promise.race([
      Promise.all([database, Promise.resolve().then(importQuery)]),
      aborted,
    ]);
    attemptSignal.throwIfAborted();
    pendingDb = null;
    return { db, queryLines };
  } catch (error) {
    // Promise.all 已接住两条分支的拒绝；晚到的库仍会在上面的取消检查中关闭。
    controller.abort(error);
    throw error;
  } finally {
    attemptSignal.removeEventListener('abort', onAbort);
  }
}
