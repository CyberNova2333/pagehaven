// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 仅构建期使用：真实 ESM 源码打包成一个经典脚本，避免异步初始化。
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ENTRY = fileURLToPath(new URL('../src/lib/reader/bootstrap.js', import.meta.url));
const VIRTUAL_ID = 'virtual:pagehaven-reader-runtime';

export function bundleReaderRuntime() {
  const result = buildSync({
    absWorkingDir: ROOT,
    entryPoints: [ENTRY],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    // 模块边界增加了接线代码；只压缩生成物空白，保持既定内联预算。
    minifyWhitespace: true,
    target: 'es2020',
    write: false,
    metafile: true,
    legalComments: 'inline',
    logLevel: 'silent',
  });
  const output = result.outputFiles;
  if (output.length !== 1 || Object.values(result.metafile.outputs).some((item) => item.imports.length)) {
    throw new Error('阅读器同步运行时必须是单一、无外部依赖的脚本');
  }
  const code = output[0].text;
  // set:html 只接收本地可信构建产物；拒绝可提前结束 HTML script 的文本。
  if (/<\/script/i.test(code)) throw new Error('阅读器运行时含 HTML script 结束标记');
  return { code, inputs: Object.keys(result.metafile.inputs).map((path) => resolve(ROOT, path)) };
}

export function readerRuntimePlugin() {
  const resolvedId = '\0' + VIRTUAL_ID;
  const watched = new Set();
  return {
    name: 'pagehaven-reader-runtime',
    resolveId(id) { if (id === VIRTUAL_ID) return resolvedId; },
    load(id) {
      if (id !== resolvedId) return;
      const { code, inputs } = bundleReaderRuntime();
      watched.clear();
      for (const file of inputs) {
        watched.add(file);
        this.addWatchFile(file);
      }
      return 'export default ' + JSON.stringify(code) + ';';
    },
    hotUpdate({ modules, file }) {
      // 按实际打包依赖刷新 SSR 虚拟模块；不只监听入口文件。
      if (!watched.has(resolve(file))) return;
      const mod = this.environment.moduleGraph.getModuleById(resolvedId);
      if (mod) return [...new Set([...modules, mod])];
    },
  };
}
